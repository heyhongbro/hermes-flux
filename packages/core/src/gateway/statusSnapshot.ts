/**
 * Gateway `/api/status` 状态快照解析、合并与登录后补拉辅助模块
 * (packages/core/src/gateway/statusSnapshot.ts)
 *
 * 【设计意图 (Why)】
 *   1. 上游 Hermes Agent `v1.0.0`（9 键）、`v1.0.7`（11 键）、`v1.1.2`（12 键）在门禁 Webapp
 *      未登录态下裁剪 `/api/status` 响应（排除 `install_id`、`fs_rename`、`config_unset`）；
 *   2. 桌面端 `ipc.ts` 与移动端 `capacitor-bridge.ts` 曾硬编码 `'0.22.5'` 作为版本缺省展示，
 *      导致版本不可用时错误宣称网关为 `0.22.5`；
 *   3. 统一在 `packages/core` 沉淀纯函数解析、诚实 `versionSource: 'status' | 'fallback'`
 *      标注及登录后已验证 `/api/status` 补拉逻辑，避免双端逻辑漂移并保持宿主桥文件精简。
 *
 * 【约束与规则 (Rules)】
 *   - 零 DOM / Node / Electron 依赖；
 *   - 登录后 `/api/status` 补拉为尽力增强（best-effort），失败绝不使已成功登录失效；
 *   - 绝不伪造 `'0.22.5'` 或任意默认版本号。
 */

import { coreT } from '../i18n/coreMessages.js';
import type { AppLang } from '../i18n/locales.js';
import { isOriginRejectionHttpError } from './wsHandshakeRejection.js';
import type {
  GatewayAuthResult,
  GatewayStatusCapabilityExtras,
  GatewayVerifiedStatusMetadata,
  GatewayVersionSource,
} from '../pal/IPlatformBridge.js';

export interface ParsedGatewayStatus {
  readonly authRequired: boolean;
  readonly version?: string;
  readonly rawVersion: string | null;
  readonly versionExplicitlyCleared?: boolean;
  readonly versionSource: GatewayVersionSource;
  readonly installId?: string;
  readonly statusVerified?: boolean;
  readonly statusMetadata?: GatewayVerifiedStatusMetadata;
  readonly statusExtras?: GatewayStatusCapabilityExtras;
}

export interface GatewayStatusHttpResponseLike {
  readonly ok: boolean;
  json(): Promise<unknown>;
  readonly body?: { cancel?: () => Promise<unknown> } | null;
}

function asStatusRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function readTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readConfigUnset(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** 校验 `/api/status` 响应是否包含至少一个可信状态字段（拒绝空对象 `{}` 或非状态 JSON）。 */
export function isCredibleGatewayStatusPayload(raw: unknown): boolean {
  const obj = asStatusRecord(raw);
  return (
    readTrimmedString(obj.version) !== undefined ||
    readTrimmedString(obj.install_id) !== undefined ||
    typeof obj.fs_rename === 'boolean' ||
    typeof obj.fs_rename_pending === 'boolean' ||
    Array.isArray(obj.config_unset) ||
    typeof obj.profile_import === 'boolean' ||
    typeof obj.private_launch === 'boolean' ||
    typeof obj.launch_link === 'boolean' ||
    readTrimmedString(obj.bound_host) !== undefined ||
    Array.isArray(obj.auth_providers) ||
    Array.isArray(obj.auth_flows)
  );
}

export function parseGatewayStatusSnapshot(raw: unknown): ParsedGatewayStatus {
  const obj = asStatusRecord(raw);
  const authRequired = obj.auth_required === true;
  const hasExplicitVersionKey = Object.prototype.hasOwnProperty.call(obj, 'version');
  const version = readTrimmedString(obj.version);
  const rawVersion = version ?? null;
  const versionExplicitlyCleared = hasExplicitVersionKey && version === undefined;
  const versionSource: GatewayVersionSource = rawVersion ? 'status' : 'fallback';
  const installId = readTrimmedString(obj.install_id);

  const fsRename = typeof obj.fs_rename === 'boolean' ? obj.fs_rename : undefined;
  const fsRenamePending = typeof obj.fs_rename_pending === 'boolean' ? obj.fs_rename_pending : undefined;
  const configUnset = readConfigUnset(obj.config_unset);
  const profileImport = typeof obj.profile_import === 'boolean' ? obj.profile_import : undefined;
  const privateLaunch = typeof obj.private_launch === 'boolean' ? obj.private_launch : undefined;
  const launchLink = typeof obj.launch_link === 'boolean' ? obj.launch_link : undefined;
  const boundHost = readTrimmedString(obj.bound_host);
  const authProviders = readConfigUnset(obj.auth_providers);
  const authFlows = readConfigUnset(obj.auth_flows);

  const hasMetadata =
    fsRename !== undefined || fsRenamePending !== undefined || configUnset !== undefined;
  const statusMetadata: GatewayVerifiedStatusMetadata | undefined = hasMetadata
    ? {
        ...(fsRename !== undefined ? { fsRename } : {}),
        ...(fsRenamePending !== undefined ? { fsRenamePending } : {}),
        ...(configUnset !== undefined ? { configUnset } : {}),
      }
    : undefined;

  const hasExtras =
    profileImport !== undefined ||
    privateLaunch !== undefined ||
    launchLink !== undefined ||
    boundHost !== undefined ||
    authProviders !== undefined ||
    authFlows !== undefined;
  const statusExtras: GatewayStatusCapabilityExtras | undefined = hasExtras
    ? {
        ...(profileImport !== undefined ? { profileImport } : {}),
        ...(privateLaunch !== undefined ? { privateLaunch } : {}),
        ...(launchLink !== undefined ? { launchLink } : {}),
        ...(boundHost !== undefined ? { boundHost } : {}),
        ...(authProviders !== undefined ? { authProviders } : {}),
        ...(authFlows !== undefined ? { authFlows } : {}),
      }
    : undefined;

  return {
    authRequired,
    ...(version ? { version } : {}),
    rawVersion,
    ...(versionExplicitlyCleared ? { versionExplicitlyCleared: true } : {}),
    versionSource,
    ...(installId ? { installId } : {}),
    ...(statusMetadata ? { statusMetadata } : {}),
    ...(statusExtras ? { statusExtras } : {}),
  };
}

export function mergeGatewayStatusSnapshots(
  preLogin: ParsedGatewayStatus,
  postLogin: ParsedGatewayStatus | null,
): ParsedGatewayStatus {
  if (!postLogin) return preLogin;

  const rawVersion = postLogin.versionExplicitlyCleared
    ? null
    : (postLogin.rawVersion ?? preLogin.rawVersion);
  const versionExplicitlyCleared =
    postLogin.versionExplicitlyCleared === true ||
    (rawVersion === null && preLogin.versionExplicitlyCleared === true);
  const versionSource: GatewayVersionSource = rawVersion ? 'status' : 'fallback';
  const installId = postLogin.installId ?? preLogin.installId;

  const preMeta = preLogin.statusMetadata;
  const postMeta = postLogin.statusMetadata;
  const fsRename = postMeta?.fsRename ?? preMeta?.fsRename;
  const fsRenamePending = postMeta?.fsRenamePending ?? preMeta?.fsRenamePending;
  const configUnset = postMeta?.configUnset ?? preMeta?.configUnset;
  const hasMetadata =
    fsRename !== undefined || fsRenamePending !== undefined || configUnset !== undefined;

  const preExtras = preLogin.statusExtras;
  const postExtras = postLogin.statusExtras;
  const profileImport = postExtras?.profileImport ?? preExtras?.profileImport;
  const privateLaunch = postExtras?.privateLaunch ?? preExtras?.privateLaunch;
  const launchLink = postExtras?.launchLink ?? preExtras?.launchLink;
  const boundHost = postExtras?.boundHost ?? preExtras?.boundHost;
  const authProviders = postExtras?.authProviders ?? preExtras?.authProviders;
  const authFlows = postExtras?.authFlows ?? preExtras?.authFlows;
  const hasExtras =
    profileImport !== undefined ||
    privateLaunch !== undefined ||
    launchLink !== undefined ||
    boundHost !== undefined ||
    authProviders !== undefined ||
    authFlows !== undefined;
  const statusVerified = postLogin.statusVerified ?? preLogin.statusVerified;

  return {
    authRequired: preLogin.authRequired,
    ...(rawVersion ? { version: rawVersion } : {}),
    rawVersion,
    ...(versionExplicitlyCleared ? { versionExplicitlyCleared: true } : {}),
    versionSource,
    ...(installId ? { installId } : {}),
    ...(statusVerified !== undefined ? { statusVerified } : {}),
    ...(hasMetadata
      ? {
          statusMetadata: {
            ...(fsRename !== undefined ? { fsRename } : {}),
            ...(fsRenamePending !== undefined ? { fsRenamePending } : {}),
            ...(configUnset !== undefined ? { configUnset } : {}),
          },
        }
      : {}),
    ...(hasExtras
      ? {
          statusExtras: {
            ...(profileImport !== undefined ? { profileImport } : {}),
            ...(privateLaunch !== undefined ? { privateLaunch } : {}),
            ...(launchLink !== undefined ? { launchLink } : {}),
            ...(boundHost !== undefined ? { boundHost } : {}),
            ...(authProviders !== undefined ? { authProviders } : {}),
            ...(authFlows !== undefined ? { authFlows } : {}),
          },
        }
      : {}),
  };
}

export function toGatewayAuthStatusFields(
  status: ParsedGatewayStatus,
): Pick<
  GatewayAuthResult,
  | 'authRequired'
  | 'version'
  | 'rawVersion'
  | 'versionSource'
  | 'installId'
  | 'statusVerified'
  | 'statusMetadata'
  | 'statusExtras'
> {
  const inferredUngatedVerified =
    status.statusVerified === undefined &&
    !status.authRequired &&
    (status.rawVersion !== null ||
      status.statusMetadata !== undefined ||
      status.statusExtras !== undefined);
  const statusVerified =
    status.statusVerified !== undefined
      ? status.statusVerified
      : inferredUngatedVerified
        ? true
        : undefined;
  return {
    authRequired: status.authRequired,
    version: status.version,
    rawVersion: status.rawVersion,
    versionSource: status.versionSource,
    ...(status.installId ? { installId: status.installId } : {}),
    ...(statusVerified !== undefined ? { statusVerified } : {}),
    ...(status.statusMetadata ? { statusMetadata: status.statusMetadata } : {}),
    ...(status.statusExtras ? { statusExtras: status.statusExtras } : {}),
  };
}

export interface GatewayAuthHttpErrorResponseLike {
  readonly status: number;
  readonly headers?:
    | { get?(name: string): string | null }
    | Readonly<Record<string, string | string[] | undefined>>
    | null;
  text?(): Promise<string>;
  json?(): Promise<unknown>;
  readonly body?: {
    cancel?: () => Promise<unknown>;
    getReader?: () => {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel?: () => Promise<unknown>;
      releaseLock?: () => void;
    };
  } | null;
}

export interface GatewayAuthHttpResponseLike extends GatewayAuthHttpErrorResponseLike {
  readonly ok: boolean;
}

export interface BoundedBodyReadOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}

export type BoundedBodyReadDetailedResult =
  | { readonly ok: true; readonly text: string; readonly truncated: boolean }
  | {
      readonly ok: false;
      readonly aborted: boolean;
      readonly reason: 'aborted' | 'timeout' | 'read-error';
      readonly errorMessage?: string;
    };

export type BoundedJsonReadResult =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | {
      readonly ok: false;
      readonly aborted: boolean;
      readonly truncated?: boolean;
      readonly reason: 'aborted' | 'timeout' | 'read-error' | 'truncated' | 'invalid-json';
      readonly errorMessage?: string;
    };

export type WsTicketAuthResponseOutcome =
  | { readonly ok: true; readonly ticket: string }
  | { readonly ok: false; readonly result: GatewayAuthResult };

export type CompletedLoginResponseOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly result: GatewayAuthResult };

const DEFAULT_AUTH_ERROR_BODY_MAX_BYTES = 16_384;
export const DEFAULT_STATUS_BODY_MAX_BYTES = 1_048_576;
const DEFAULT_AUTH_ERROR_BODY_TIMEOUT_MS = 5_000;

/**
 * 在单一 AbortController 截止时间内执行异步操作（含 headers + 响应体消费），
 * 仅在整个操作结束后才于 `finally` 清理定时器，杜绝响应体卡死导致的永久挂起。
 */
export async function runWithDeadline<T>(
  timeoutMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const ms =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
      ? timeoutMs
      : 10_000;
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function readBoundedResponseTextDetailed(
  res: GatewayAuthHttpErrorResponseLike,
  options: BoundedBodyReadOptions = {},
): Promise<BoundedBodyReadDetailedResult> {
  const maxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : DEFAULT_AUTH_ERROR_BODY_MAX_BYTES;
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_AUTH_ERROR_BODY_TIMEOUT_MS;

  if (options.signal?.aborted) {
    await safeCancelBody({ ok: false, json: async () => ({}), body: res.body });
    return { ok: false, aborted: true, reason: 'aborted', errorMessage: 'Request aborted' };
  }

  let abortReason: 'aborted' | 'timeout' | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbortCleanup: (() => void) | undefined;
  let activeReader:
    | { cancel?: () => Promise<unknown>; releaseLock?: () => void }
    | undefined;

  const abortPromise = new Promise<'aborted' | 'timeout'>((resolve) => {
    const triggerAbort = (reason: 'aborted' | 'timeout'): void => {
      if (abortReason !== null) return;
      abortReason = reason;
      if (activeReader?.cancel) {
        void activeReader.cancel().catch(() => undefined);
      } else {
        void safeCancelBody({ ok: false, json: async () => ({}), body: res.body });
      }
      resolve(reason);
    };
    timer = setTimeout(() => triggerAbort('timeout'), timeoutMs);
    if (options.signal) {
      const onSignalAbort = (): void => triggerAbort('aborted');
      options.signal.addEventListener('abort', onSignalAbort, { once: true });
      onAbortCleanup = () => options.signal?.removeEventListener('abort', onSignalAbort);
    }
  });

  const makeAbortFailure = (reason: 'aborted' | 'timeout'): BoundedBodyReadDetailedResult => ({
    ok: false,
    aborted: true,
    reason,
    errorMessage: reason === 'timeout' ? 'Response body timed out' : 'Request aborted',
  });

  const readWork = (async (): Promise<BoundedBodyReadDetailedResult> => {
    try {
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        activeReader = reader;
        const decoder = new TextDecoder();
        let collected = '';
        let totalBytes = 0;
        let truncated = false;
        try {
          while (abortReason === null) {
            const step = await Promise.race([reader.read(), abortPromise]);
            if (step === 'aborted' || step === 'timeout' || abortReason !== null) {
              return makeAbortFailure(abortReason ?? (step === 'timeout' ? 'timeout' : 'aborted'));
            }
            if (step.done) break;
            const chunk = step.value;
            if (!chunk || chunk.byteLength === 0) continue;
            const remaining = maxBytes - totalBytes;
            if (remaining <= 0) {
              truncated = true;
              void reader.cancel?.().catch(() => undefined);
              break;
            }
            if (chunk.byteLength > remaining) {
              collected += decoder.decode(chunk.subarray(0, remaining), { stream: false });
              totalBytes = maxBytes;
              truncated = true;
              void reader.cancel?.().catch(() => undefined);
              break;
            }
            collected += decoder.decode(chunk, { stream: true });
            totalBytes += chunk.byteLength;
          }
          if (abortReason !== null) return makeAbortFailure(abortReason);
          collected += decoder.decode();
          return { ok: true, text: collected, truncated };
        } finally {
          reader.releaseLock?.();
          activeReader = undefined;
        }
      }

      if (typeof res.text === 'function') {
        const textPromise = res.text();
        void textPromise.catch(() => undefined);
        const result = await Promise.race([textPromise, abortPromise]);
        if (result === 'aborted' || result === 'timeout' || abortReason !== null) {
          return makeAbortFailure(abortReason ?? (result === 'timeout' ? 'timeout' : 'aborted'));
        }
        const truncated = result.length > maxBytes;
        return { ok: true, text: truncated ? result.slice(0, maxBytes) : result, truncated };
      }

      if (typeof res.json === 'function') {
        const jsonPromise = res.json();
        void jsonPromise.catch(() => undefined);
        const result = await Promise.race([jsonPromise, abortPromise]);
        if (result === 'aborted' || result === 'timeout' || abortReason !== null) {
          return makeAbortFailure(abortReason ?? (result === 'timeout' ? 'timeout' : 'aborted'));
        }
        const serialized = JSON.stringify(result) ?? '';
        const truncated = serialized.length > maxBytes;
        return {
          ok: true,
          text: truncated ? serialized.slice(0, maxBytes) : serialized,
          truncated,
        };
      }

      return { ok: true, text: '', truncated: false };
    // gate-degrade: 响应体读取中止或流异常时显式返回失败原因，绝不静默伪造空对象
    } catch (err: unknown) {
      if (abortReason !== null || options.signal?.aborted) {
        return makeAbortFailure(abortReason ?? 'aborted');
      }
      return {
        ok: false,
        aborted: false,
        reason: 'read-error',
        errorMessage: err instanceof Error ? err.message : String(err ?? 'Response read failed'),
      };
    }
  })();

  try {
    return await readWork;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    onAbortCleanup?.();
    void readWork.catch(() => undefined);
  }
}

/**
 * 带字节上限与截止时间的响应体安全读取器：
 * 超过 `maxBytes`、触发 `signal` 中止或超时时立即 cancel 底层流并返回安全结果，绝不阻塞或抛未捕获异常。
 */
export async function readBoundedResponseText(
  res: GatewayAuthHttpErrorResponseLike,
  options: BoundedBodyReadOptions = {},
): Promise<string> {
  const outcome = await readBoundedResponseTextDetailed(res, options);
  return outcome.ok ? outcome.text : '';
}

/**
 * 带截止时间与字节上限的 JSON 对象响应体读取器：
 * 绝不将超时、AbortError 或流异常静默吞为 `{}`，显式区分中止/超时与非法 JSON。
 */
export async function readBoundedResponseJson(
  res: GatewayAuthHttpErrorResponseLike,
  options: BoundedBodyReadOptions = {},
): Promise<BoundedJsonReadResult> {
  const raw = await readBoundedResponseTextDetailed(res, options);
  if (!raw.ok) return raw;
  if (raw.truncated) {
    return {
      ok: false,
      aborted: false,
      truncated: true,
      reason: 'truncated',
      errorMessage: 'Response body exceeded size limit',
    };
  }
  if (!raw.text.trim()) {
    return {
      ok: false,
      aborted: false,
      reason: 'invalid-json',
      errorMessage: 'Empty JSON response body',
    };
  }
  try {
    const parsed: unknown = JSON.parse(raw.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        aborted: false,
        reason: 'invalid-json',
        errorMessage: 'Expected JSON object response',
      };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  // gate-degrade: 非法 JSON 响应显式返回 invalid-json，绝不回退空对象伪装成功
  } catch (err: unknown) {
    return {
      ok: false,
      aborted: false,
      reason: 'invalid-json',
      errorMessage: err instanceof Error ? err.message : 'Invalid JSON response',
    };
  }
}

const JSON_CONTENT_TYPE_RE = /\bapplication\/(?:[a-z0-9.+-]+\+)?json\b|\btext\/json\b/i;

function readResponseHeaderValue(
  headers: GatewayAuthHttpErrorResponseLike['headers'],
  name: string,
): string | null {
  if (!headers) return null;
  const getter = (headers as { get?: (key: string) => string | null }).get;
  if (typeof getter === 'function') {
    return getter.call(headers, name);
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() !== target) continue;
    if (typeof v === 'string') return v;
    if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
  }
  return null;
}

/**
 * 在统一截止时间与字节上限内等待 HTTP 2xx 密码登录响应体正常结束：
 * - 允许合法的空响应体（200/204）、合法非 JSON 文本响应体（如 `text/plain`）及完整 JSON 响应体；
 * - 若响应声明为 JSON 且非空体无法通过 `JSON.parse`（如正常 EOF 截断 `{"ok":`），或响应体超时/中止/超限，
 *   则一律返回 `{ ok: false }`，阻止提交 Cookie、阻止后续 `POST /api/auth/ws-ticket` 与 WS 拨号。
 */
export async function verifyCompletedLoginResponse(
  res: GatewayAuthHttpErrorResponseLike,
  latency: number,
  lang?: AppLang,
  readOptions?: BoundedBodyReadOptions,
): Promise<CompletedLoginResponseOutcome> {
  const bodyOutcome = await readBoundedResponseTextDetailed(res, readOptions);
  if (!bodyOutcome.ok) {
    return {
      ok: false,
      result: {
        ok: false,
        message: coreT(
          'gateway.networkFailed',
          { error: bodyOutcome.errorMessage || coreT('gateway.unreachable', undefined, lang) },
          lang,
        ),
        latency,
      },
    };
  }
  if (bodyOutcome.truncated) {
    return {
      ok: false,
      result: {
        ok: false,
        message: coreT(
          'gateway.networkFailed',
          { error: 'Login response body exceeded size limit' },
          lang,
        ),
        latency,
      },
    };
  }
  const contentType = readResponseHeaderValue(res.headers, 'content-type');
  const trimmed = bodyOutcome.text.trim();
  if (contentType && JSON_CONTENT_TYPE_RE.test(contentType) && trimmed.length > 0) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const isPlainObject = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
      const isCapacitorEmptyJsonBody = parsed === '';
      if (!isPlainObject && !isCapacitorEmptyJsonBody) {
        return {
          ok: false,
          result: {
            ok: false,
            message: coreT(
              'gateway.networkFailed',
              { error: 'Incomplete JSON login response' },
              lang,
            ),
            latency,
          },
        };
      }
    // gate-degrade: 声明为 JSON 的非空登录响应若截断或损坏，显式返回失败，严禁继续签发票据或写入 Cookie
    } catch {
      return {
        ok: false,
        result: {
          ok: false,
          message: coreT(
            'gateway.networkFailed',
            { error: 'Incomplete JSON login response' },
            lang,
          ),
          latency,
        },
      };
    }
  }
  return { ok: true };
}

/**
 * 统一解析 Desktop IPC 与 Mobile Capacitor 的 `POST /api/auth/ws-ticket` 响应：
 * - 非 2xx 走 `buildGatewayAuthHttpFailureResult`（含 403 Origin 识别与限时流取消）；
 * - 2xx 在同一截止时间与字节上限内解析 JSON，严禁吞掉 Abort/超时；
 * - 严格要求返回非空 trim 后字符串 `ticket`，否则一律返回 `{ ok: false }` 阻断裸 `/api/ws` 拨号。
 */
export async function parseWsTicketAuthResponse(
  res: GatewayAuthHttpResponseLike,
  latency: number,
  lang?: AppLang,
  readOptions?: BoundedBodyReadOptions,
): Promise<WsTicketAuthResponseOutcome> {
  if (!res.ok) {
    return {
      ok: false,
      result: await buildGatewayAuthHttpFailureResult(res, 'ticket', latency, lang, readOptions),
    };
  }
  const jsonOutcome = await readBoundedResponseJson(res, readOptions);
  if (!jsonOutcome.ok) {
    if (jsonOutcome.aborted || jsonOutcome.reason === 'read-error') {
      return {
        ok: false,
        result: {
          ok: false,
          message: coreT(
            'gateway.networkFailed',
            { error: jsonOutcome.errorMessage || coreT('gateway.unreachable', undefined, lang) },
            lang,
          ),
          latency,
        },
      };
    }
    return {
      ok: false,
      result: {
        ok: false,
        authError: true,
        message: coreT('gateway.ticketMissing', undefined, lang),
        latency,
      },
    };
  }
  const ticket = readTrimmedString(jsonOutcome.data.ticket);
  if (!ticket) {
    return {
      ok: false,
      result: {
        ok: false,
        authError: true,
        message: coreT('gateway.ticketMissing', undefined, lang),
        latency,
      },
    };
  }
  return { ok: true, ticket };
}

/**
 * 统一解析 `/auth/password-login` 与 `/api/auth/ws-ticket` 的非 2xx 失败响应：
 * 仅在 HTTP 403 时在截止时间与字节上限内读取响应体，识别上游 `origin` / `webapp.public_url` / `csrf` 拒连；
 * 流超时或中止时立即 cancel 并输出安全的 `originRejected: false` 失败结果。
 */
export async function buildGatewayAuthHttpFailureResult(
  res: GatewayAuthHttpErrorResponseLike,
  kind: 'login' | 'ticket',
  latency: number,
  lang?: AppLang,
  readOptions?: BoundedBodyReadOptions,
): Promise<GatewayAuthResult> {
  let originRejected = false;
  if (res.status === 403) {
    const rawDetail = await readBoundedResponseText(res, readOptions);
    if (rawDetail) {
      let detail = rawDetail;
      try {
        const parsed = asStatusRecord(JSON.parse(rawDetail));
        detail =
          readTrimmedString(parsed.detail) ??
          readTrimmedString(parsed.message) ??
          readTrimmedString(parsed.error) ??
          rawDetail;
        // gate-degrade: 非 JSON 403 响应体直接按原始文本匹配 Origin 关键词
      } catch {
        detail = rawDetail;
      }
      originRejected = isOriginRejectionHttpError(403, detail);
    }
  } else {
    await safeCancelBody({ ok: false, json: async () => ({}), body: res.body });
  }

  const isAuthErr = res.status === 401 || res.status === 403;
  const msgKey =
    kind === 'ticket'
      ? 'gateway.ticketFailed'
      : isAuthErr
        ? 'gateway.authFailed'
        : 'gateway.loginError';

  return {
    ok: false,
    ...(isAuthErr ? { authError: true } : {}),
    ...(originRejected ? { originRejected: true } : {}),
    message: coreT(msgKey, { status: res.status }, lang),
    latency,
  };
}

export function formatGatewayAuthSuccessMessage(
  latency: number,
  status: Pick<ParsedGatewayStatus, 'rawVersion'>,
  lang?: AppLang,
): string {
  if (status.rawVersion) {
    return coreT('gateway.authSuccess', { latency, version: status.rawVersion }, lang);
  }
  return coreT('gateway.authSuccessNoVersion', { latency }, lang);
}

async function safeCancelBody(res: GatewayStatusHttpResponseLike): Promise<void> {
  try {
    await res.body?.cancel?.();
    // gate-degrade: 响应体释放失败属于已关闭连接清理，忽略即可
  } catch {
    return;
  }
}

export async function refreshAuthenticatedGatewayStatus(options: {
  baseUrl: string;
  preLogin: ParsedGatewayStatus;
  fetchStatus: (
    url: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ) => Promise<GatewayStatusHttpResponseLike>;
  cookies?: string;
  timeoutMs?: number;
}): Promise<ParsedGatewayStatus> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    Origin: options.baseUrl,
    ...(options.cookies ? { Cookie: options.cookies } : {}),
  };
  const deadlineMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? options.timeoutMs
      : 5_000;
  const controller = new AbortController();
  let activeRes: GatewayStatusHttpResponseLike | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadlinePromise = new Promise<ParsedGatewayStatus>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      if (activeRes) {
        void safeCancelBody(activeRes);
      }
      resolve(options.preLogin);
    }, deadlineMs);
  });

  const workPromise = (async (): Promise<ParsedGatewayStatus> => {
    try {
      const res = await options.fetchStatus(`${options.baseUrl}/api/status`, headers, controller.signal);
      activeRes = res;
      if (controller.signal.aborted || !res.ok) {
        await safeCancelBody(res);
        return options.preLogin;
      }
      let payload: unknown;
      try {
        payload = await res.json();
        // gate-degrade: 登录后 /api/status 返回非 JSON 或流被中止时保留登录前快照，不使登录失效
      } catch {
        await safeCancelBody(res);
        return options.preLogin;
      }
      if (controller.signal.aborted) {
        return options.preLogin;
      }
      const parsed = parseGatewayStatusSnapshot(payload);
      if (!isCredibleGatewayStatusPayload(payload)) {
        if (parsed.versionExplicitlyCleared) {
          return {
            ...options.preLogin,
            version: undefined,
            rawVersion: null,
            versionExplicitlyCleared: true,
            versionSource: 'fallback',
            statusVerified: false,
          };
        }
        return options.preLogin;
      }
      return mergeGatewayStatusSnapshots(options.preLogin, {
        ...parsed,
        statusVerified: true,
      });
      // gate-degrade: 登录后 /api/status 补拉异常时保留登录前快照，不使已成功登录失效
    } catch {
      return options.preLogin;
    }
  })();

  try {
    return await Promise.race([workPromise, deadlinePromise]);
  } finally {
    clearTimeout(timer);
    void workPromise.then(() => undefined, () => undefined);
  }
}
