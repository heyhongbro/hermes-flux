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
  text?(): Promise<string>;
  json?(): Promise<unknown>;
  readonly body?: { cancel?: () => Promise<unknown> } | null;
}

/**
 * 统一解析 `/auth/password-login` 与 `/api/auth/ws-ticket` 的非 2xx 失败响应：
 * 仅在 HTTP 403 时读取响应体并识别上游 `origin` / `webapp.public_url` / `csrf` 拒连，
 * 输出带 `originRejected: true` 的结构化 `GatewayAuthResult`，消除 Desktop/Mobile 双端漂移。
 */
export async function buildGatewayAuthHttpFailureResult(
  res: GatewayAuthHttpErrorResponseLike,
  kind: 'login' | 'ticket',
  latency: number,
  lang?: AppLang,
): Promise<GatewayAuthResult> {
  let originRejected = false;
  if (res.status === 403) {
    let rawDetail = '';
    try {
      if (typeof res.text === 'function') {
        rawDetail = await res.text();
      } else if (typeof res.json === 'function') {
        rawDetail = JSON.stringify(await res.json());
      }
      // gate-degrade: 403 响应体不可读时按普通鉴权失败处理
    } catch {
      rawDetail = '';
    }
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
