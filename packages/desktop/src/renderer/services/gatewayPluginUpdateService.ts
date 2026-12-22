import {
  PLUGIN_CHECK_TIMEOUT_MS,
  PLUGIN_MANAGE_TIMEOUT_MS,
  PLUGIN_UPDATE_CHECK_TTL_MS,
  RELAY_PLUGIN_NAME,
  createCheckFailedPluginUpdateState,
  createCheckingPluginUpdateState,
  createNotInstalledPluginUpdateState,
  evaluatePluginUpdateFromGatewayData,
  fetchLatestPluginManifest,
  formatPluginVersionOrRef,
  isCommitSha,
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
  return /401[12]|closed|disconnect|GATEWAY_MIGRATED|GATEWAY_OFFLINE|socket|tunnel|timeout/i.test(
    extractErrorText(err),
  );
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
  return /401|403|Unauthorized|Forbidden|linger/i.test(extractErrorText(err));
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
  ): Promise<{ row: AgentPluginRow | null; legacyDetected: boolean }> => {
    try {
      const listRes = await client.request<PluginsManagePayload>(
        'plugins.manage',
        { action: 'list' },
        PLUGIN_CHECK_TIMEOUT_MS,
      );
      return { row: extractRelayPluginRow(listRes?.plugins), legacyDetected: false };
    } catch (err) {
      if (isMethodNotFoundError(err)) {
        const legacyRes = await client.request<PluginsManagePayload>(
          'plugins.list',
          {},
          PLUGIN_CHECK_TIMEOUT_MS,
        );
        return {
          row: normalizePluginRowVersion(extractRelayPluginRow(legacyRes?.plugins)),
          legacyDetected: true,
        };
      }
      if (isTimeoutError(err)) {
        const fallbackRes = await client.request<PluginsManagePayload>(
          'plugins.list',
          {},
          PLUGIN_CHECK_TIMEOUT_MS,
        );
        return {
          row: normalizePluginRowVersion(extractRelayPluginRow(fallbackRes?.plugins)),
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
    if (
      !opts?.force &&
      existing &&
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

    const inFlight = inFlightChecks.get(gatewayId);
    if (inFlight) return inFlight;

    let task: Promise<GatewayPluginUpdateState | undefined> | null = null;
    task = (async (): Promise<GatewayPluginUpdateState | undefined> => {
      if (existing && existing.installed) {
        setStateAndNotify(gatewayId, { ...existing, phase: 'checking', errorMessage: null });
      } else {
        setStateAndNotify(gatewayId, createCheckingPluginUpdateState(gatewayId));
      }
      try {
        // 并行发起本地 /status 快速探活与 CDN latest.json，避免同步拉取远端插件目录超时
        const manifestPromise = getLatestManifest(Boolean(opts?.force));
        const statusRow = await probePluginDashboardStatus(gatewayId);
        if (disposed || inFlightUpdates.has(gatewayId)) return states.get(gatewayId);
        const { row, legacyDetected } = statusRow
          ? { row: statusRow, legacyDetected: false }
          : await fetchPluginRow(client);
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
          row.source !== 'catalog' &&
          !row.pinned_sha;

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
  ): Promise<GatewayPluginUpdateState | undefined> => {
    if (disposed) return undefined;
    const gw = deps.getGateways().find((item) => item.id === gatewayId);
    const client = deps.getClient(gatewayId);
    let currentVersion = prev.latestVersion ?? prev.currentVersion;
    let currentSha = prev.latestSha ?? prev.currentSha;

    if (client) {
      try {
        const statusRow = await probePluginDashboardStatus(gatewayId);
        const row = statusRow ?? (await fetchPluginRow(client)).row;
        if (disposed) return undefined;
        if (row) {
          currentVersion = row.version ?? currentVersion;
          currentSha = row.installed_sha ?? currentSha;
        }
      // gate-degrade: 重启后兜底保留目标版本摘要，稍后常规 check 会再次对账
      } catch {}
    }

    if (disposed) return undefined;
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

    try {
      await deps.restProxy(gatewayId, {
        path: '/api/gateway/restart',
        method: 'POST',
        noRetry: true,
      });
    } catch (err) {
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

    if (isRelayGateway(gatewayId)) {
      const deadline = nowFn() + restartPollBudgetMs;
      let disconnectedForRestart = false;
      while (!disposed && nowFn() <= deadline) {
        try {
          const actionRes = (await deps.restProxy(gatewayId, {
            path: '/api/actions/gateway-restart/status',
            method: 'GET',
          })) as RestartStatusPayload | null;
          if (actionRes) {
            const textBlob = `${actionRes.error ?? ''}\n${actionRes.output ?? ''}`.toLowerCase();
            if (
              textBlob.includes('linger is not enabled') ||
              (actionRes.running === false && typeof actionRes.exit_code === 'number' && actionRes.exit_code !== 0)
            ) {
              const manualFallback: GatewayPluginUpdateState = {
                ...prev,
                phase: 'restart_manual_required',
                manualCommand: 'hermes gateway restart',
                errorMessage: actionRes.error || deps.t('settings.pluginUpdateRestartManualHint'),
              };
              setStateAndNotify(gatewayId, manualFallback);
              return manualFallback;
            }
            if (actionRes.running === true) {
              await sleepCancellable(pollIntervalMs);
              continue;
            }
            if (actionRes.running === false && actionRes.exit_code === 0) {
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
      if (disposed) return undefined;
      const ready = await deps.waitForGatewayReady(gatewayId, 90_000);
      if (disposed) return undefined;
      if (!ready) {
        const manualFallback: GatewayPluginUpdateState = {
          ...prev,
          phase: 'restart_manual_required',
          manualCommand: 'hermes gateway restart',
          errorMessage: deps.t('settings.pluginUpdateRestartManualHint'),
        };
        setStateAndNotify(gatewayId, manualFallback);
        return manualFallback;
      }
      if (disconnectedForRestart) {
        try {
          const statusRes = (await deps.restProxy(gatewayId, {
            path: '/api/actions/gateway-restart/status',
            method: 'GET',
          })) as RestartStatusPayload | null;
          const textBlob = `${statusRes?.error ?? ''}\n${statusRes?.output ?? ''}`.toLowerCase();
          if (
            statusRes &&
            (textBlob.includes('linger is not enabled') ||
              (statusRes.running === false && typeof statusRes.exit_code === 'number' && statusRes.exit_code !== 0))
          ) {
            const manualFallback: GatewayPluginUpdateState = {
              ...prev,
              phase: 'restart_manual_required',
              manualCommand: 'hermes gateway restart',
              errorMessage: statusRes.error || deps.t('settings.pluginUpdateRestartManualHint'),
            };
            setStateAndNotify(gatewayId, manualFallback);
            return manualFallback;
          }
        // gate-degrade: older gateways may omit restart status endpoint after reconnect
        } catch {}
      }
      return finalizeUpdatedState(gatewayId, prev);
    }

    // Direct 拓扑不等待 WS 断线，通过 REST + list 轮询收敛
    const deadline = nowFn() + restartPollBudgetMs;
    while (!disposed && nowFn() <= deadline) {
      let actionDone = false;
      try {
        const actionRes = (await deps.restProxy(gatewayId, {
          path: '/api/actions/gateway-restart/status',
          method: 'GET',
        })) as RestartStatusPayload | null;
        if (actionRes) {
          const textBlob = `${actionRes.error ?? ''}\n${actionRes.output ?? ''}`.toLowerCase();
          if (
            textBlob.includes('linger is not enabled') ||
            (actionRes.running === false && typeof actionRes.exit_code === 'number' && actionRes.exit_code !== 0)
          ) {
            const manualFallback: GatewayPluginUpdateState = {
              ...prev,
              phase: 'restart_manual_required',
              manualCommand: 'hermes gateway restart',
              errorMessage: actionRes.error || deps.t('settings.pluginUpdateRestartManualHint'),
            };
            setStateAndNotify(gatewayId, manualFallback);
            return manualFallback;
          }
          if (actionRes.running === false && actionRes.exit_code === 0) {
            actionDone = true;
          }
        }
      // gate-degrade: 部分版本不含 gateway-restart/status 端点时继续检查 /api/status 与 list
      } catch {}

      let fluxConnected = false;
      try {
        const statusRes = (await deps.restProxy(gatewayId, {
          path: '/api/status',
          method: 'GET',
        })) as GatewayStatusPayload | null;
        fluxConnected = statusRes?.gateway_platforms?.flux_relay?.state === 'connected';
      // gate-degrade: 重启窗口内短暂不可达属正常现象
      } catch {}

      if (fluxConnected || actionDone) {
        return finalizeUpdatedState(gatewayId, prev);
      }
      await sleepCancellable(pollIntervalMs);
    }
    if (disposed) return undefined;

    const fallback: GatewayPluginUpdateState = {
      ...prev,
      phase: 'restart_manual_required',
      manualCommand: 'hermes gateway restart',
      errorMessage: deps.t('settings.pluginUpdateRestartManualHint'),
    };
    setStateAndNotify(gatewayId, fallback);
    return fallback;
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
      return finalizeUpdatedState(gatewayId, current);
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
