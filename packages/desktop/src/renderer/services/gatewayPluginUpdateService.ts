import {
  PLUGIN_CHECK_TIMEOUT_MS,
  PLUGIN_MANAGE_TIMEOUT_MS,
  PLUGIN_UPDATE_CHECK_TTL_MS,
  RELAY_PLUGIN_NAME,
  compareSemver,
  createCheckFailedPluginUpdateState,
  createCheckingPluginUpdateState,
  createNotInstalledPluginUpdateState,
  evaluatePluginUpdateFromGatewayData,
  fetchLatestPluginManifest,
  formatPluginVersionOrRef,
  isCommitSha,
  isValidSemver,
  normalizeScanFindings,
  resolveManualPluginUpdateCommand,
  summarizeGatewayPluginUpdates,
  type AgentPluginRow,
  type GatewayPluginUpdateState,
  type GatewayPluginUpdateSummary,
  type GatewayRestProxyRequest,
  type PluginCheckRow,
  type PluginLatestManifestInfo,
  type PluginScanFinding,
} from '@hermes-flux/core';
import type { I18nKey } from '@hermes-flux/ui';

export interface PluginUpdateRpcClient {
  request<T = unknown>(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
}

export interface PluginUpdateGatewayDescriptor {
  readonly id: string;
  readonly name: string;
  readonly enabled?: boolean;
  readonly hasRelay?: boolean;
  readonly routeKind?: string;
  readonly status?: string;
}

export interface GatewayPluginUpdateServiceDeps {
  readonly getGateways: () => readonly PluginUpdateGatewayDescriptor[];
  readonly getClient: (gatewayId: string) => PluginUpdateRpcClient | null;
  readonly restProxy: (gatewayId: string, request: GatewayRestProxyRequest) => Promise<unknown>;
  readonly waitForGatewayReady: (gatewayId: string, timeoutMs: number) => Promise<boolean>;
  readonly onGatewayRestartCompleted?: (gatewayId: string) => void;
  readonly onStateChange: () => void;
  readonly showToast?: (message: string, durationMs?: number, tone?: 'success' | 'info' | 'warning' | 'error') => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly fetchLatestManifest?: () => Promise<PluginLatestManifestInfo | null>;
  readonly now?: () => number;
  readonly pollIntervalMs?: number;
  readonly restartPollBudgetMs?: number;
}

export interface GatewayPluginUpdateService {
  getState(gatewayId: string): GatewayPluginUpdateState | undefined;
  getStatesMap(): ReadonlyMap<string, GatewayPluginUpdateState>;
  getSummary(): GatewayPluginUpdateSummary;
  checkGateway(gatewayId: string, opts?: { force?: boolean }): Promise<GatewayPluginUpdateState | undefined>;
  checkAllConnected(opts?: { force?: boolean }): Promise<void>;
  startUpdate(
    gatewayId: string,
    opts?: { acceptCapabilities?: boolean; force?: boolean },
  ): Promise<GatewayPluginUpdateState | undefined>;
  restartGateway(gatewayId: string): Promise<GatewayPluginUpdateState | undefined>;
  cancelPendingConfirm(gatewayId: string): void;
  pruneGateways(activeGatewayIds: ReadonlySet<string>): void;
  dispose(): void;
}

interface PluginsManagePayload {
  readonly plugins?: AgentPluginRow[];
  readonly check_results?: PluginCheckRow[];
  readonly ok?: boolean;
  readonly unchanged?: boolean;
  readonly restart_required?: boolean;
  readonly consent_required?: boolean;
  readonly delta_lines?: string[];
  readonly delta?: Record<string, string[]>;
  readonly sha?: string;
  readonly scan_blocked?: boolean;
  readonly scan_verdict?: string;
  readonly scan_findings?: PluginScanFinding[];
  readonly error?: string;
}

interface GatewayStatusPayload {
  readonly gateway_platforms?: Record<string, { readonly state?: string }>;
}

interface RestartStatusPayload {
  readonly ok?: boolean;
  readonly running?: boolean;
  readonly exit_code?: number | null;
  readonly error?: string | null;
  readonly output?: string | null;
}

function extractErrorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown; error?: unknown };
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message.trim();
    if (typeof rec.error === 'string' && rec.error.trim()) return rec.error.trim();
    if (typeof rec.code === 'number' || typeof rec.code === 'string') return String(rec.code);
  }
  return err == null ? '' : String(err);
}

function isMethodNotFoundError(err: unknown): boolean {
  if (err && typeof err === 'object' && (err as { code?: unknown }).code === -32601) {
    return true;
  }
  return /-32601|Method not found|Unknown method/i.test(extractErrorText(err));
}

function isTimeoutError(err: unknown): boolean {
  return /\btimed?\s*out\b|etimedout|timeout/i.test(extractErrorText(err));
}

function normalizePluginRowVersion(row: AgentPluginRow | null): AgentPluginRow | null {
  if (!row) return null;
  if (typeof row.version === 'string' && row.version.trim() === '?') {
    return { ...row, version: '' };
  }
  return row;
}

function isMidRpcDisconnectError(err: unknown): boolean {
  return /401[12]|closed|disconnect|GATEWAY_MIGRATED|GATEWAY_OFFLINE|GATEWAY_DEPARTED|socket|tunnel|timeout/i.test(
    extractErrorText(err),
  );
}

function isPostRestartRelayDisconnectError(err: unknown): boolean {
  if (isManualRestartCondition(err)) return false;
  const text = extractErrorText(err);
  if (/\b4011\b|GATEWAY_OFFLINE/i.test(text)) return false;
  return /\b4012\b|GATEWAY_DEPARTED|GATEWAY_MIGRATED|closed|disconnect|socket|tunnel|timeout/i.test(text);
}

function extractRelayPluginRow(plugins?: readonly AgentPluginRow[] | null): AgentPluginRow | null {
  if (!plugins) return null;
  return (
    plugins.find(
      (item) => item.name === RELAY_PLUGIN_NAME || item.key === RELAY_PLUGIN_NAME,
    ) ?? null
  );
}

function isManualRestartCondition(err: unknown): boolean {
  return /\b401\b|\b403\b|Unauthorized|Forbidden|linger/i.test(extractErrorText(err));
}

const MANIFEST_CACHE_TTL_MS = 60_000;
const PLUGIN_STATUS_PROBE_TIMEOUT_MS = 4_000;

export function createGatewayPluginUpdateService(
  deps: GatewayPluginUpdateServiceDeps,
): GatewayPluginUpdateService {
  const nowFn = deps.now ?? (() => Date.now());
  const pollIntervalMs = deps.pollIntervalMs ?? 800;
  const restartPollBudgetMs = deps.restartPollBudgetMs ?? 25_000;
  const fetchManifestFn = deps.fetchLatestManifest ?? (() => fetchLatestPluginManifest());

  const states = new Map<string, GatewayPluginUpdateState>();
  const inFlightChecks = new Map<string, Promise<GatewayPluginUpdateState | undefined>>();
  const inFlightUpdates = new Map<string, Promise<GatewayPluginUpdateState | undefined>>();
  const activeTimers = new Map<ReturnType<typeof setTimeout>, () => void>();
  let cachedManifest: { value: PluginLatestManifestInfo; fetchedAtMs: number } | null = null;
  let inFlightManifest: Promise<PluginLatestManifestInfo | null> | null = null;
  let disposed = false;

  const setStateAndNotify = (gatewayId: string, next: GatewayPluginUpdateState): void => {
    if (disposed) return;
    states.set(gatewayId, next);
    deps.onStateChange();
  };

  const isRelayGateway = (gatewayId: string): boolean => {
    const gw = deps.getGateways().find((item) => item.id === gatewayId);
    return Boolean(gw && (gw.hasRelay || gw.routeKind === 'relay'));
  };

  const sleepCancellable = (ms: number): Promise<void> => {
    if (ms <= 0 || disposed) return Promise.resolve();
    return new Promise((resolve) => {
      const id = setTimeout(() => {
        activeTimers.delete(id);
        resolve();
      }, ms);
      activeTimers.set(id, resolve);
    });
  };

  const raceWithTimeout = <T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> => {
    if (ms <= 0 || disposed) return Promise.resolve(fallback);
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<T>((resolve) => {
      timerId = setTimeout(() => {
        if (timerId !== null) activeTimers.delete(timerId);
        resolve(fallback);
      }, ms);
      activeTimers.set(timerId, () => resolve(fallback));
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timerId !== null) {
        clearTimeout(timerId);
        activeTimers.delete(timerId);
      }
    });
  };

  const probePluginDashboardStatus = async (gatewayId: string): Promise<AgentPluginRow | null> => {
    try {
      const res = await raceWithTimeout(
        deps.restProxy(gatewayId, {
          method: 'GET',
          path: `/api/plugins/${RELAY_PLUGIN_NAME}/status`,
          noRetry: true,
        }),
        PLUGIN_STATUS_PROBE_TIMEOUT_MS,
        null,
      );
      if (!res || typeof res !== 'object') return null;
      const payload = res as { installed?: unknown; pluginVersion?: unknown };
      if (payload.installed !== true) return null;
      const ver = typeof payload.pluginVersion === 'string' ? payload.pluginVersion.trim() : '';
      if (!ver) return null;
      return {
        name: RELAY_PLUGIN_NAME,
        key: RELAY_PLUGIN_NAME,
        version: ver,
        description: '',
        source: 'git',
        status: 'enabled',
        portable: false,
        install_dir: '',
        has_desktop_half: false,
        servers: [],
      };
    // gate-degrade: 404/未挂载/旧版插件不支持 /status 时静默降级至 RPC 探测
    } catch {
      return null;
    }
  };

  const fetchPluginRow = async (
    client: PluginUpdateRpcClient,
    gatewayId: string,
  ): Promise<{ row: AgentPluginRow | null; legacyDetected: boolean }> => {
    try {
      const listRes = await client.request<PluginsManagePayload>(
        'plugins.manage',
        { action: 'list' },
        PLUGIN_CHECK_TIMEOUT_MS,
      );
      if (!Array.isArray(listRes?.plugins)) {
        throw new Error('Invalid plugins.manage list payload');
      }
      return { row: extractRelayPluginRow(listRes.plugins), legacyDetected: false };
    } catch (err) {
      if (isMethodNotFoundError(err)) {
        const legacyRes = await client.request<PluginsManagePayload>(
          'plugins.list',
          {},
          PLUGIN_CHECK_TIMEOUT_MS,
        );
        if (!Array.isArray(legacyRes?.plugins)) {
          throw new Error('Invalid plugins.list payload');
        }
        return {
          row: normalizePluginRowVersion(extractRelayPluginRow(legacyRes.plugins)),
          legacyDetected: true,
        };
      }
      if (isTimeoutError(err)) {
        const statusRow = await probePluginDashboardStatus(gatewayId);
        if (statusRow) {
          return { row: statusRow, legacyDetected: false };
        }
        const fallbackRes = await client.request<PluginsManagePayload>(
          'plugins.list',
          {},
          PLUGIN_CHECK_TIMEOUT_MS,
        );
        if (!Array.isArray(fallbackRes?.plugins)) {
          throw new Error('Invalid plugins.list payload');
        }
        return {
          row: normalizePluginRowVersion(extractRelayPluginRow(fallbackRes.plugins)),
          legacyDetected: false,
        };
      }
      throw err;
    }
  };

  const getLatestManifest = (force: boolean): Promise<PluginLatestManifestInfo | null> => {
    if (!force && cachedManifest && nowFn() - cachedManifest.fetchedAtMs < MANIFEST_CACHE_TTL_MS) {
      return Promise.resolve(cachedManifest.value);
    }
    if (!force && inFlightManifest) {
      return inFlightManifest;
    }
    // gate-degrade: 官网 latest.json 兜底失败时返回 null，不影响原生 RPC 检测结果
    const promise = Promise.resolve()
      .then(() => fetchManifestFn())
      .then((val) => {
        if (!disposed && val) {
          cachedManifest = { value: val, fetchedAtMs: nowFn() };
        }
        return val ?? null;
      })
      .catch(() => null)
      .finally(() => {
        if (inFlightManifest === promise) inFlightManifest = null;
      });
    inFlightManifest = promise;
    return promise;
  };

  const checkGateway = async (
    gatewayId: string,
    opts?: { force?: boolean },
  ): Promise<GatewayPluginUpdateState | undefined> => {
    if (disposed) return undefined;
    if (inFlightUpdates.has(gatewayId)) return states.get(gatewayId);
    const gw = deps.getGateways().find((item) => item.id === gatewayId);
    if (!gw || gw.enabled === false) return states.get(gatewayId);
    if (gw.status && gw.status !== 'connected') return states.get(gatewayId);
    const client = deps.getClient(gatewayId);
    if (!client) return states.get(gatewayId);

    const existing = states.get(gatewayId);
    if (!opts?.force && existing) {
      if (
        existing.phase === 'consent_required' ||
        existing.phase === 'scan_caution' ||
        existing.phase === 'scan_blocked' ||
        existing.phase === 'restart_manual_required'
      ) {
        return existing;
      }
      if (
        existing.phase !== 'updating' &&
        existing.phase !== 'reconnecting' &&
        existing.phase !== 'restarting' &&
        existing.phase !== 'failed' &&
        existing.phase !== 'checking' &&
        existing.checkedAtMs > 0 &&
        nowFn() - existing.checkedAtMs < PLUGIN_UPDATE_CHECK_TTL_MS
      ) {
        return existing;
      }
    }

    const inFlight = inFlightChecks.get(gatewayId);
    if (inFlight) return inFlight;

    let task: Promise<GatewayPluginUpdateState | undefined> | null = null;
    task = (async (): Promise<GatewayPluginUpdateState | undefined> => {
      if (existing && existing.installed) {
        if (opts?.force) {
          setStateAndNotify(gatewayId, { ...existing, phase: 'checking', errorMessage: null });
        }
      } else {
        setStateAndNotify(gatewayId, createCheckingPluginUpdateState(gatewayId));
      }
      try {
        // 并行发起本地 list 读取与 CDN latest.json；超时时再降级至 /status 与内存 plugins.list
        const manifestPromise = getLatestManifest(Boolean(opts?.force));
        const { row, legacyDetected } = await fetchPluginRow(client, gatewayId);
        if (disposed || inFlightUpdates.has(gatewayId)) return states.get(gatewayId);
        if (!row) {
          const empty = createNotInstalledPluginUpdateState(gatewayId, nowFn(), {
            nativeManageSupported: !legacyDetected,
          });
          setStateAndNotify(gatewayId, empty);
          return empty;
        }

        if (!existing?.installed) {
          const interim = evaluatePluginUpdateFromGatewayData({
            gatewayId,
            row,
            checkRow: null,
            legacyDetected,
            latestManifest: null,
            nowMs: 0,
          });
          setStateAndNotify(gatewayId, { ...interim, phase: 'checking', checkedAtMs: 0 });
        }

        const latestManifest = await manifestPromise;
        if (disposed || inFlightUpdates.has(gatewayId)) return states.get(gatewayId);

        const canSkipRemoteCheck =
          !legacyDetected &&
          Boolean(latestManifest?.version) &&
          Boolean(row.version && !isCommitSha(row.version)) &&
          row.source === 'git' &&
          !row.pinned_sha &&
          !row.installed_sha;

        let checkRow: PluginCheckRow | null = null;
        if (!legacyDetected && !canSkipRemoteCheck) {
          try {
            const checkRes = await client.request<PluginsManagePayload>(
              'plugins.manage',
              { action: 'check' },
              PLUGIN_CHECK_TIMEOUT_MS,
            );
            checkRow =
              checkRes?.check_results?.find((entry) => entry.name === RELAY_PLUGIN_NAME) ?? null;
          // gate-degrade: check 失败或网络不可达时保留 list 安装基本信息
          } catch {
            checkRow = null;
          }
        }
        if (disposed || inFlightUpdates.has(gatewayId)) return states.get(gatewayId);

        const evaluated = evaluatePluginUpdateFromGatewayData({
          gatewayId,
          row,
          checkRow,
          legacyDetected,
          latestManifest,
          nowMs: nowFn(),
        });
        setStateAndNotify(gatewayId, evaluated);
        return evaluated;
      // gate-degrade: 检查失败保留现有状态或记录可重试的 failed 状态，不阻塞主对话
      } catch (err) {
        if (existing && existing.installed && states.get(gatewayId)?.phase === 'checking') {
          setStateAndNotify(gatewayId, existing);
        } else if ((!existing || !existing.installed) && !inFlightUpdates.has(gatewayId)) {
          setStateAndNotify(
            gatewayId,
            createCheckFailedPluginUpdateState(gatewayId, 0, extractErrorText(err) || null),
          );
        }
        return states.get(gatewayId);
      } finally {
        if (task && inFlightChecks.get(gatewayId) === task) {
          inFlightChecks.delete(gatewayId);
        }
      }
    })();

    inFlightChecks.set(gatewayId, task);
    return task;
  };

  const checkAllConnected = async (opts?: { force?: boolean }): Promise<void> => {
    const connected = deps
      .getGateways()
      .filter((gw) => gw.enabled !== false && (!gw.status || gw.status === 'connected'));
    await Promise.all(connected.map((gw) => checkGateway(gw.id, opts)));
  };

  const finalizeUpdatedState = async (
    gatewayId: string,
    prev: GatewayPluginUpdateState,
    opts?: { skipStaleVersionGuard?: boolean },
  ): Promise<GatewayPluginUpdateState | undefined> => {
    if (disposed) return undefined;
    const gw = deps.getGateways().find((item) => item.id === gatewayId);
    const client = deps.getClient(gatewayId);
    let currentVersion = prev.latestVersion ?? prev.currentVersion;
    let currentSha = prev.latestSha ?? prev.currentSha;
    let observedVersion = '';

    if (client) {
      try {
        const { row } = await fetchPluginRow(client, gatewayId);
        if (disposed) return undefined;
        if (row) {
          const rawVer = typeof row.version === 'string' ? row.version.trim() : '';
          observedVersion = rawVer === '?' ? '' : rawVer;
          if (observedVersion) currentVersion = observedVersion;
          if (row.installed_sha) currentSha = row.installed_sha;
        }
      // gate-degrade: 重启后兜底保留目标版本摘要，稍后常规 check 会再次对账
      } catch {}
    }

    if (disposed) return undefined;
    const targetVersion = (prev.latestVersion ?? prev.updateTarget ?? '').trim();
    if (
      !opts?.skipStaleVersionGuard &&
      observedVersion &&
      targetVersion &&
      isValidSemver(targetVersion) &&
      isValidSemver(observedVersion) &&
      compareSemver(targetVersion, observedVersion) > 0
    ) {
      const stale: GatewayPluginUpdateState = {
        ...prev,
        phase: 'restart_manual_required',
        currentVersion: observedVersion,
        currentSha,
        updateAvailable: true,
        checkedAtMs: nowFn(),
        manualCommand: 'hermes gateway restart',
        consent: undefined,
        scanVerdict: null,
        scanFindings: undefined,
        errorMessage: deps.t('settings.pluginUpdateRestartManualHint'),
      };
      setStateAndNotify(gatewayId, stale);
      return stale;
    }

    const done: GatewayPluginUpdateState = {
      ...prev,
      phase: 'updated',
      currentVersion,
      currentSha,
      updateAvailable: false,
      checkedAtMs: nowFn(),
      consent: undefined,
      scanVerdict: null,
      scanFindings: undefined,
      errorMessage: null,
    };
    setStateAndNotify(gatewayId, done);
    if (!disposed && deps.showToast) {
      const refLabel = formatPluginVersionOrRef(currentSha || currentVersion);
      deps.showToast(
        deps.t('settings.pluginUpdateToastSuccess', { name: gw?.name ?? gatewayId, version: refLabel }),
        3200,
        'success',
      );
    }
    return done;
  };

  const performNativeRestart = async (
    gatewayId: string,
    prev: GatewayPluginUpdateState,
  ): Promise<GatewayPluginUpdateState | undefined> => {
    setStateAndNotify(gatewayId, {
      ...prev,
      phase: 'restarting',
      errorMessage: null,
    });

    let postRestartDisconnected = false;
    try {
      await deps.restProxy(gatewayId, {
        path: '/api/gateway/restart',
        method: 'POST',
        noRetry: true,
      });
    } catch (err) {
      if (isRelayGateway(gatewayId) && isPostRestartRelayDisconnectError(err)) {
        postRestartDisconnected = true;
        setStateAndNotify(gatewayId, {
          ...prev,
          phase: 'reconnecting',
          errorMessage: null,
        });
      } else {
        const next: GatewayPluginUpdateState = {
          ...prev,
          phase: 'restart_manual_required',
          manualCommand: resolveManualPluginUpdateCommand({
            provenanceClass: prev.provenanceClass,
            restartOnly: true,
          }),
          errorMessage: isManualRestartCondition(err)
            ? deps.t('settings.pluginUpdateRestartManualHint')
            : extractErrorText(err),
        };
        setStateAndNotify(gatewayId, next);
        return next;
      }
    }

    const makeManualFallback = (errorMessage?: string | null): GatewayPluginUpdateState => {
      const manualFallback: GatewayPluginUpdateState = {
        ...prev,
        phase: 'restart_manual_required',
        manualCommand: 'hermes gateway restart',
        errorMessage: errorMessage || deps.t('settings.pluginUpdateRestartManualHint'),
      };
      setStateAndNotify(gatewayId, manualFallback);
      return manualFallback;
    };

    if (isRelayGateway(gatewayId)) {
      let disconnectedForRestart = postRestartDisconnected;
      let sawActionRunning = false;
      let actionCompleted = false;
      if (!postRestartDisconnected) {
        const deadline = nowFn() + restartPollBudgetMs;
        while (!disposed && nowFn() <= deadline) {
          try {
            const actionRes = (await deps.restProxy(gatewayId, {
              path: '/api/actions/gateway-restart/status',
              method: 'GET',
              noRetry: true,
            })) as RestartStatusPayload | null;
            if (actionRes) {
              const textBlob = `${actionRes.error ?? ''}\n${actionRes.output ?? ''}`.toLowerCase();
              if (
                textBlob.includes('linger is not enabled') ||
                (actionRes.running === false && typeof actionRes.exit_code === 'number' && actionRes.exit_code !== 0)
              ) {
                return makeManualFallback(actionRes.error);
              }
              if (actionRes.running === true) {
                sawActionRunning = true;
                await sleepCancellable(pollIntervalMs);
                continue;
              }
              if (actionRes.running === false && actionRes.exit_code === 0) {
                actionCompleted = true;
                disconnectedForRestart = true;
                break;
              }
            }
            break;
          } catch (err) {
            if (isMidRpcDisconnectError(err)) {
              disconnectedForRestart = true;
            }
            break;
          }
        }
      }
      if (disposed) return undefined;
      if (!postRestartDisconnected && sawActionRunning && !actionCompleted && !disconnectedForRestart) {
        return makeManualFallback();
      }
      if (disconnectedForRestart && !postRestartDisconnected) {
        setStateAndNotify(gatewayId, {
          ...prev,
          phase: 'reconnecting',
          errorMessage: null,
        });
      }
      const ready = await deps.waitForGatewayReady(gatewayId, 90_000);
      if (disposed) return undefined;
      if (!ready) {
        return makeManualFallback();
      }
      if (disconnectedForRestart) {
        const verifyDeadline = nowFn() + restartPollBudgetMs;
        while (!disposed && nowFn() <= verifyDeadline) {
          try {
            const statusRes = (await deps.restProxy(gatewayId, {
              path: '/api/actions/gateway-restart/status',
              method: 'GET',
              noRetry: true,
            })) as RestartStatusPayload | null;
            const textBlob = `${statusRes?.error ?? ''}\n${statusRes?.output ?? ''}`.toLowerCase();
            if (
              statusRes &&
              (textBlob.includes('linger is not enabled') ||
                (statusRes.running === false && typeof statusRes.exit_code === 'number' && statusRes.exit_code !== 0))
            ) {
              return makeManualFallback(statusRes.error);
            }
            if (statusRes?.running === true) {
              await sleepCancellable(pollIntervalMs);
              continue;
            }
            break;
          } catch (err) {
            if (isMidRpcDisconnectError(err)) {
              await sleepCancellable(pollIntervalMs);
              const reReady = await deps.waitForGatewayReady(gatewayId, 90_000);
              if (disposed) return undefined;
              if (!reReady) return makeManualFallback();
              continue;
            }
            // gate-degrade: older gateways may omit restart status endpoint after reconnect
            break;
          }
        }
      }
      if (disposed) return undefined;
      deps.onGatewayRestartCompleted?.(gatewayId);
      return finalizeUpdatedState(gatewayId, prev);
    }

    // Direct 拓扑不等待 WS 断线，通过 REST + list 轮询收敛
    const deadline = nowFn() + restartPollBudgetMs;
    while (!disposed && nowFn() <= deadline) {
      let actionStatusResponded = false;
      let actionDone = false;
      try {
        const actionRes = (await deps.restProxy(gatewayId, {
          path: '/api/actions/gateway-restart/status',
          method: 'GET',
        })) as RestartStatusPayload | null;
        if (actionRes && typeof actionRes.running === 'boolean') {
          actionStatusResponded = true;
          const textBlob = `${actionRes.error ?? ''}\n${actionRes.output ?? ''}`.toLowerCase();
          if (
            textBlob.includes('linger is not enabled') ||
            (actionRes.running === false && typeof actionRes.exit_code === 'number' && actionRes.exit_code !== 0)
          ) {
            return makeManualFallback(actionRes.error);
          }
          if (actionRes.running === true || (actionRes.running === false && actionRes.exit_code == null)) {
            await sleepCancellable(pollIntervalMs);
            continue;
          }
          if (actionRes.running === false && actionRes.exit_code === 0) {
            actionDone = true;
          }
        }
      // gate-degrade: 部分版本不含 gateway-restart/status 端点时继续检查 /api/status 与 list
      } catch {}

      let fluxConnected = false;
      if (actionDone || !actionStatusResponded) {
        try {
          const statusRes = (await deps.restProxy(gatewayId, {
            path: '/api/status',
            method: 'GET',
          })) as GatewayStatusPayload | null;
          fluxConnected = statusRes?.gateway_platforms?.flux_relay?.state === 'connected';
        // gate-degrade: 重启窗口内短暂不可达属正常现象
        } catch {}
      }

      if (actionDone || (!actionStatusResponded && fluxConnected)) {
        deps.onGatewayRestartCompleted?.(gatewayId);
        return finalizeUpdatedState(gatewayId, prev);
      }
      await sleepCancellable(pollIntervalMs);
    }
    if (disposed) return undefined;

    return makeManualFallback();
  };

  const startUpdate = async (
    gatewayId: string,
    opts?: { acceptCapabilities?: boolean; force?: boolean },
  ): Promise<GatewayPluginUpdateState | undefined> => {
    if (disposed) return undefined;
    const inflight = inFlightUpdates.get(gatewayId);
    if (inflight) return inflight;

    const current = states.get(gatewayId) ?? createNotInstalledPluginUpdateState(gatewayId, nowFn());
    const client = deps.getClient(gatewayId);
    if (!client) return current;

    const task = (async (): Promise<GatewayPluginUpdateState | undefined> => {
      setStateAndNotify(gatewayId, {
        ...current,
        phase: 'updating',
        errorMessage: null,
      });

      let updateRes: PluginsManagePayload | null = null;
      let recoveredMidRpcDisconnect = false;

      try {
        updateRes = await client.request<PluginsManagePayload>(
          'plugins.manage',
          {
            action: 'update',
            name: RELAY_PLUGIN_NAME,
            ...(opts?.acceptCapabilities ? { accept_capabilities: true } : {}),
            ...(opts?.force ? { force: true } : {}),
          },
          PLUGIN_MANAGE_TIMEOUT_MS,
        );
      } catch (err) {
        if (!isRelayGateway(gatewayId) || !isMidRpcDisconnectError(err)) {
          const failed: GatewayPluginUpdateState = {
            ...current,
            phase: 'failed',
            errorMessage: extractErrorText(err),
          };
          setStateAndNotify(gatewayId, failed);
          return failed;
        }
        recoveredMidRpcDisconnect = true;
        setStateAndNotify(gatewayId, {
          ...current,
          phase: 'reconnecting',
          errorMessage: null,
        });
        const ready = await deps.waitForGatewayReady(gatewayId, PLUGIN_MANAGE_TIMEOUT_MS);
        if (disposed) return undefined;
        if (!ready) {
          const timeoutState: GatewayPluginUpdateState = {
            ...current,
            phase: 'failed',
            errorMessage: deps.t('settings.pluginUpdateReconnectTimeout'),
          };
          setStateAndNotify(gatewayId, timeoutState);
          return timeoutState;
        }
      }

      if (updateRes?.consent_required) {
        const consentState: GatewayPluginUpdateState = {
          ...current,
          phase: 'consent_required',
          consent: {
            ...(updateRes.sha ? { sha: updateRes.sha } : {}),
            deltaLines: updateRes.delta_lines ?? [],
            ...(updateRes.delta ? { delta: updateRes.delta } : {}),
          },
        };
        setStateAndNotify(gatewayId, consentState);
        return consentState;
      }

      if (updateRes?.scan_blocked) {
        const verdict = (updateRes.scan_verdict || 'dangerous').toLowerCase();
        const scanState: GatewayPluginUpdateState = {
          ...current,
          phase: verdict === 'caution' ? 'scan_caution' : 'scan_blocked',
          scanVerdict: verdict,
          scanFindings: normalizeScanFindings(updateRes.scan_findings),
          errorMessage: updateRes.error ?? null,
        };
        setStateAndNotify(gatewayId, scanState);
        return scanState;
      }

      if (!recoveredMidRpcDisconnect && updateRes?.ok === false) {
        const failed: GatewayPluginUpdateState = {
          ...current,
          phase: 'failed',
          errorMessage: updateRes.error || deps.t('settings.pluginUpdateFailedGeneric'),
        };
        setStateAndNotify(gatewayId, failed);
        return failed;
      }

      // 检查是否需要按需触发原生重启
      let fluxState: string | undefined;
      try {
        const statusRes = (await deps.restProxy(gatewayId, {
          path: '/api/status',
          method: 'GET',
        })) as GatewayStatusPayload | null;
        fluxState = statusRes?.gateway_platforms?.flux_relay?.state;
      // gate-degrade: 无法读取 /api/status 时仅依据 restart_required 决策
      } catch {}

      const changed = updateRes ? updateRes.unchanged !== true : true;
      const needsRestart =
        changed &&
        (Boolean(updateRes?.restart_required) ||
          (typeof fluxState === 'string' && fluxState !== 'connected') ||
          recoveredMidRpcDisconnect);

      if (needsRestart) {
        return performNativeRestart(gatewayId, current);
      }
      return finalizeUpdatedState(gatewayId, current, { skipStaleVersionGuard: updateRes?.unchanged === true });
    })();

    inFlightUpdates.set(gatewayId, task);
    try {
      return await task;
    } finally {
      if (inFlightUpdates.get(gatewayId) === task) {
        inFlightUpdates.delete(gatewayId);
      }
    }
  };

  const restartGateway = async (
    gatewayId: string,
  ): Promise<GatewayPluginUpdateState | undefined> => {
    if (disposed) return undefined;
    const inflight = inFlightUpdates.get(gatewayId);
    if (inflight) return inflight;
    const prev = states.get(gatewayId) ?? createNotInstalledPluginUpdateState(gatewayId, nowFn());
    const task = performNativeRestart(gatewayId, prev);
    inFlightUpdates.set(gatewayId, task);
    try {
      return await task;
    } finally {
      if (inFlightUpdates.get(gatewayId) === task) {
        inFlightUpdates.delete(gatewayId);
      }
    }
  };

  const cancelPendingConfirm = (gatewayId: string): void => {
    const prev = states.get(gatewayId);
    if (!prev) return;
    setStateAndNotify(gatewayId, {
      ...prev,
      phase: prev.updateAvailable ? (prev.autoUpdateSupported ? 'available' : 'manual_required') : 'up_to_date',
      consent: undefined,
      scanVerdict: null,
      scanFindings: undefined,
      errorMessage: null,
    });
  };

  const pruneGateways = (activeGatewayIds: ReadonlySet<string>): void => {
    let changed = false;
    for (const id of [...states.keys()]) {
      if (!activeGatewayIds.has(id)) {
        states.delete(id);
        changed = true;
      }
    }
    if (changed) deps.onStateChange();
  };

  const dispose = (): void => {
    disposed = true;
    for (const [id, resolve] of activeTimers) {
      clearTimeout(id);
      resolve();
    }
    activeTimers.clear();
    inFlightChecks.clear();
    inFlightUpdates.clear();
    cachedManifest = null;
    inFlightManifest = null;
  };

  return {
    getState: (gatewayId) => states.get(gatewayId),
    getStatesMap: () => states,
    getSummary: () => summarizeGatewayPluginUpdates(states, deps.getGateways()),
    checkGateway,
    checkAllConnected,
    startUpdate,
    restartGateway,
    cancelPendingConfirm,
    pruneGateways,
    dispose,
  };
}
