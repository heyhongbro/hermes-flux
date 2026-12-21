import {
  PLUGIN_MANAGE_TIMEOUT_MS,
  RELAY_PLUGIN_NAME,
  RELAY_PLUGIN_REPO_URL,
  buildRelayInstallTargetKey,
  classifyRelayEnrollError,
  isDirectRelayInstallEligible,
  isRelaySyntheticUrl,
  normalizeGatewayOriginUrl,
  normalizeScanFindings,
  type GatewayEndpointConfig,
  type GatewayInstanceConfig,
  type GatewayPluginUpdateState,
  type GatewayRelayInstallConsent,
  type GatewayRelayInstallMode,
  type GatewayRelayInstallState,
  type GatewayRestProxyRequest,
  type GatewayRoutePolicy,
  type PluginScanFinding,
} from '@hermes-flux/core';
import type { I18nKey } from '@hermes-flux/ui';
import type { GatewayPluginUpdateService, PluginUpdateRpcClient } from './gatewayPluginUpdateService.js';

export interface RelayInstallGatewayDescriptor {
  readonly id: string;
  readonly name: string;
  readonly url: string;
  readonly installId?: string;
  readonly enabled?: boolean;
  readonly hasRelay?: boolean;
  readonly routeKind?: string;
  readonly activeRouteKind?: string;
  readonly activeEndpointUrl?: string;
  readonly status?: string;
  readonly endpoints?: readonly GatewayEndpointConfig[];
  readonly routePolicy?: GatewayRoutePolicy;
  readonly pluginUpdate?: GatewayPluginUpdateState;
}

export interface RelayInstallCloudBindingContext {
  readonly createAutoEnrollBindingCode: (
    ttlSec: number,
    expectedInstallId?: string,
  ) => Promise<{
    ok: boolean;
    preAuthKey?: string;
    expiresAtMs?: number;
    ttlSec?: number;
    message?: string;
  }>;
  readonly refreshCloudInstances: () => Promise<void>;
  readonly getCloudInstanceIds: () => ReadonlySet<string>;
  readonly updateInstanceRoutes?: (
    instanceId: string,
    endpoints: readonly Partial<GatewayEndpointConfig>[],
    routePolicy?: GatewayRoutePolicy,
  ) => Promise<{ ok: boolean; message?: string }>;
  readonly persistLocalInstallId?: (gatewayId: string, installId: string) => void;
}

export interface GatewayRelayInstallServiceDeps {
  readonly getGateways: () => readonly RelayInstallGatewayDescriptor[];
  readonly getClient: (gatewayId: string) => PluginUpdateRpcClient | null;
  readonly restProxy: (gatewayId: string, request: GatewayRestProxyRequest) => Promise<unknown>;
  readonly pluginUpdateService?: Pick<GatewayPluginUpdateService, 'getState' | 'checkGateway'>;
  readonly onStateChange: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly now?: () => number;
  readonly pollIntervalMs?: number;
  readonly restartPollBudgetMs?: number;
  readonly bindingCodeTtlSec?: number;
}

export interface GatewayRelayInstallService {
  bindCloudContext(ctx: RelayInstallCloudBindingContext): void;
  getStateForGateway(gw: { id: string; installId?: string | null; url?: string | null }): GatewayRelayInstallState | undefined;
  getStatesMap(): ReadonlyMap<string, GatewayRelayInstallState>;
  startInstall(gatewayId: string, opts?: { acceptCapabilities?: boolean; force?: boolean }): Promise<GatewayRelayInstallState | undefined>;
  confirmInstall(gatewayId: string, opts: { acceptCapabilities?: boolean; force?: boolean }): Promise<GatewayRelayInstallState | undefined>;
  retry(gatewayId: string): Promise<GatewayRelayInstallState | undefined>;
  reset(gatewayId: string): void;
  dispose(): void;
}

interface PluginsManageInspectPayload {
  readonly ok?: boolean;
  readonly sha?: string;
  readonly commit?: string;
  readonly capability_hash?: string;
  readonly capabilities?: readonly string[];
  readonly delta_lines?: readonly string[];
  readonly delta?: Readonly<Record<string, readonly string[]>>;
  readonly error?: string;
}

interface PluginsManageInstallPayload {
  readonly ok?: boolean;
  readonly restart_required?: boolean;
  readonly gateway_reloaded?: boolean;
  readonly dashboard_api_failed?: readonly string[];
  readonly consent_required?: boolean;
  readonly sha?: string;
  readonly capability_hash?: string;
  readonly delta_lines?: readonly string[];
  readonly delta?: Readonly<Record<string, readonly string[]>>;
  readonly scan_blocked?: boolean;
  readonly scan_verdict?: string;
  readonly scan_findings?: readonly PluginScanFinding[];
  readonly error?: string;
}

interface PluginDashboardStatusPayload {
  readonly enrolled?: boolean;
  readonly instanceId?: string | null;
  readonly installId?: string | null;
}

interface PluginDashboardEnrollPayload {
  readonly ok?: boolean;
  readonly instanceId?: string | null;
  readonly installId?: string | null;
  readonly detail?: string;
}

interface RestartStatusPayload {
  readonly running?: boolean;
  readonly exit_code?: number | null;
  readonly error?: string | null;
  readonly output?: string | null;
}

function appendLog(prev: readonly string[] | undefined, line: string): string[] {
  const next = [...(prev ?? []), line];
  return next.length > 40 ? next.slice(next.length - 40) : next;
}

function isRestartFailurePayload(res: RestartStatusPayload | null): boolean {
  if (!res) return false;
  const textBlob = `${res.error ?? ''}\n${res.output ?? ''}`.toLowerCase();
  return (
    textBlob.includes('linger is not enabled') ||
    (res.running === false && typeof res.exit_code === 'number' && res.exit_code !== 0)
  );
}

function isPluginAlreadyExistsError(text?: string | null): boolean {
  if (!text) return false;
  return /already\s+exists|already\s+installed/i.test(text);
}

function isInstallTimeoutError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /timeout|timed\s+out|etimedout|abort/i.test(msg);
}

interface ListedPluginEntry {
  readonly name?: string;
  readonly id?: string;
  readonly slug?: string;
  readonly enabled?: boolean;
  readonly disabled?: boolean;
  readonly status?: string;
}

interface PluginsManageListPayload {
  readonly plugins?: readonly ListedPluginEntry[];
  readonly items?: readonly ListedPluginEntry[];
}

async function probeInstalledPluginViaList(
  client: PluginUpdateRpcClient,
): Promise<{ installed: boolean; disabled: boolean } | null> {
  try {
    const res = await client.request<PluginsManageListPayload | readonly ListedPluginEntry[]>(
      'plugins.manage',
      { action: 'list' },
      15_000,
    );
    let list: readonly ListedPluginEntry[] = [];
    if (Array.isArray(res)) {
      list = res;
    } else if (res && typeof res === 'object') {
      const payload = res as PluginsManageListPayload;
      list = payload.plugins ?? payload.items ?? [];
    }
    const hit = list.find((item: ListedPluginEntry) => {
      if (!item || typeof item !== 'object') return false;
      const key = String(item.name ?? item.id ?? item.slug ?? '').trim().toLowerCase();
      return key === RELAY_PLUGIN_NAME;
    });
    if (!hit) return { installed: false, disabled: false };
    const statusLower = String(hit.status ?? '').toLowerCase();
    const disabled = hit.enabled === false || hit.disabled === true || statusLower === 'disabled';
    return { installed: true, disabled };
  // gate-degrade: older gateways may not support plugins.manage list action during pre-check or timeout recovery
  } catch {
    return null;
  }
}

async function ensurePluginEnabledForInstall(
  client: PluginUpdateRpcClient,
  alreadyEnabledKnown: boolean,
): Promise<void> {
  if (alreadyEnabledKnown) return;
  try {
    await client.request<PluginsManageInstallPayload>(
      'plugins.manage',
      { action: 'toggle', name: RELAY_PLUGIN_NAME, enable: true },
      PLUGIN_MANAGE_TIMEOUT_MS,
    );
  // gate-degrade: toggle enable is best-effort after already-installed detection; /status probe below verifies activation
  } catch {
    // ignore benign already-enabled or unsupported toggle errors
  }
}

function isDirectEndpoint(ep: GatewayEndpointConfig): boolean {
  return Boolean(ep.url?.trim() && !isRelaySyntheticUrl(ep.url));
}

function buildLocalEndpointsSnapshot(gw: RelayInstallGatewayDescriptor): GatewayEndpointConfig[] {
  const out: GatewayEndpointConfig[] = [];
  const seen = new Set<string>();
  for (const ep of gw.endpoints ?? []) {
    if (!isDirectEndpoint(ep)) continue;
    const norm = normalizeGatewayOriginUrl(ep.url);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push({ ...ep, url: ep.url.trim().replace(/\/+$/, '') });
  }
  const cleanUrl = (gw.url ?? '').trim().replace(/\/+$/, '');
  if (cleanUrl && !isRelaySyntheticUrl(cleanUrl)) {
    const norm = normalizeGatewayOriginUrl(cleanUrl);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.unshift({
        id: 'ep_local',
        kind: gw.routeKind === 'lan' ? 'lan' : 'custom-direct',
        url: cleanUrl,
        label: gw.name || 'Direct',
        priority: 0,
        enabled: true,
      });
    }
  }
  return out;
}

export function createGatewayRelayInstallService(
  deps: GatewayRelayInstallServiceDeps,
): GatewayRelayInstallService {
  const nowFn = deps.now ?? (() => Date.now());
  const pollIntervalMs = deps.pollIntervalMs ?? 800;
  const restartPollBudgetMs = deps.restartPollBudgetMs ?? 25_000;
  const bindingCodeTtlSec = deps.bindingCodeTtlSec ?? 60;

  let cloudCtx: RelayInstallCloudBindingContext | null = null;
  const states = new Map<string, GatewayRelayInstallState>();
  const inFlight = new Map<string, Promise<GatewayRelayInstallState | undefined>>();
  const activeTimers = new Map<ReturnType<typeof setTimeout>, () => void>();
  let disposed = false;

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

  const resolveGateway = (gatewayId: string, targetKeyHint?: string): RelayInstallGatewayDescriptor | undefined => {
    const list = deps.getGateways();
    const byId = list.find((g) => g.id === gatewayId);
    if (byId) return byId;
    if (targetKeyHint) {
      return list.find((g) => buildRelayInstallTargetKey(g) === targetKeyHint);
    }
    for (const [k, s] of states) {
      if (s.gatewayId === gatewayId) {
        const matched = list.find((g) => buildRelayInstallTargetKey(g) === k);
        if (matched) return matched;
      }
    }
    return undefined;
  };

  const findStateEntryByGatewayId = (gatewayId: string): { key: string; state: GatewayRelayInstallState } | undefined => {
    const gw = resolveGateway(gatewayId);
    if (gw) {
      const k = buildRelayInstallTargetKey(gw);
      const st = states.get(k);
      if (st) return { key: k, state: st };
    }
    for (const [k, st] of states) {
      if (st.gatewayId === gatewayId) return { key: k, state: st };
    }
    return undefined;
  };

  const setState = (key: string, next: GatewayRelayInstallState): GatewayRelayInstallState => {
    if (disposed) return next;
    states.set(key, next);
    deps.onStateChange();
    return next;
  };

  const rekeyStateIfNeeded = (oldKey: string, nextKey: string, nextState: GatewayRelayInstallState): string => {
    if (oldKey !== nextKey) {
      states.delete(oldKey);
    }
    setState(nextKey, { ...nextState, targetKey: nextKey });
    return nextKey;
  };

  const getPluginUpdate = (gw: RelayInstallGatewayDescriptor): GatewayPluginUpdateState | undefined =>
    gw.pluginUpdate ?? deps.pluginUpdateService?.getState(gw.id);

  const probeDashboardStatus = async (gatewayId: string): Promise<PluginDashboardStatusPayload | null> => {
    const res = await deps.restProxy(gatewayId, {
      method: 'GET',
      path: `/api/plugins/${RELAY_PLUGIN_NAME}/status`,
      noRetry: true,
    });
    return (res && typeof res === 'object' ? (res as PluginDashboardStatusPayload) : null);
  };

  const syncLocalEndpointsIfNeeded = async (
    instanceId: string,
    localEndpoints: readonly GatewayEndpointConfig[],
    routePolicy?: GatewayRoutePolicy,
  ): Promise<void> => {
    if (!cloudCtx?.updateInstanceRoutes || localEndpoints.length === 0) return;
    try {
      await cloudCtx.updateInstanceRoutes(instanceId, localEndpoints, routePolicy);
    // gate-degrade: endpoint sync after successful enroll is best-effort and does not undo binding
    } catch {
      // ignore non-fatal endpoint sync failure
    }
  };

  const resolveAlreadyEnrolledOutcome = async (
    key: string,
    base: GatewayRelayInstallState,
    gw: RelayInstallGatewayDescriptor,
    statusInfo: PluginDashboardStatusPayload | null,
    logPrefix: string,
  ): Promise<GatewayRelayInstallState> => {
    const enrolledId = (statusInfo?.instanceId ?? '').trim();
    const enrolledInstallId = (statusInfo?.installId ?? gw.installId ?? '').trim() || undefined;
    if (cloudCtx) {
      try {
        await cloudCtx.refreshCloudInstances();
      // gate-degrade: ownership check falls back to cached cloud instance set if refresh fails transiently
      } catch {
        // ignore transient refresh failure
      }
    }
    const owned = Boolean(enrolledId && cloudCtx?.getCloudInstanceIds().has(enrolledId));
    if (owned) {
      if (enrolledInstallId && cloudCtx?.persistLocalInstallId) {
        cloudCtx.persistLocalInstallId(gw.id, enrolledInstallId);
      }
      return setState(key, {
        ...base,
        phase: 'done',
        steps: { ...base.steps, enroll: 'done' },
        enrolledInstanceId: enrolledId,
        enrolledInstallId: enrolledInstallId ?? null,
        errorCode: null,
        errorMessage: null,
        technicalLog: appendLog(base.technicalLog, `${logPrefix}: already enrolled to current account (${enrolledId})`),
        updatedAtMs: nowFn(),
      });
    }
    return setState(key, {
      ...base,
      phase: 'conflict_409',
      steps: { ...base.steps, enroll: 'error' },
      conflictInstanceId: enrolledId || null,
      errorCode: 'ALREADY_ENROLLED',
      errorMessage: deps.t('settings.directInstallConflictDesc'),
      technicalLog: appendLog(base.technicalLog, `${logPrefix}: 409 ALREADY_ENROLLED (${enrolledId || 'unknown'})`),
      updatedAtMs: nowFn(),
    });
  };

  const execute = async (
    gatewayId: string,
    opts?: { acceptCapabilities?: boolean; force?: boolean },
  ): Promise<GatewayRelayInstallState | undefined> => {
    if (disposed) return undefined;
    const prevEntry = findStateEntryByGatewayId(gatewayId);
    const initialGw = resolveGateway(gatewayId, prevEntry?.key);
    if (!initialGw) return undefined;

    let key = prevEntry?.key ?? buildRelayInstallTargetKey(initialGw);
    const pluginUpdate = getPluginUpdate(initialGw);
    const eligibility = isDirectRelayInstallEligible({
      ...initialGw,
      pluginUpdate,
    });
    const mode: GatewayRelayInstallMode = prevEntry?.state.mode ?? eligibility.mode;
    const localEndpointsSnapshot = buildLocalEndpointsSnapshot(initialGw);
    const localRoutePolicy = initialGw.routePolicy;

    let current: GatewayRelayInstallState = {
      targetKey: key,
      gatewayId: initialGw.id,
      mode,
      phase: mode === 'bind_only' ? 'enrolling' : 'installing',
      steps:
        mode === 'bind_only'
          ? { install: 'skipped', restart: 'skipped', enroll: 'active' }
          : { install: 'active', restart: 'pending', enroll: 'pending' },
      inspectedSha: prevEntry?.state.inspectedSha ?? null,
      inspectedCapabilityHash: prevEntry?.state.inspectedCapabilityHash ?? null,
      technicalLog: prevEntry?.state.technicalLog ?? [],
      updatedAtMs: nowFn(),
    };
    setState(key, current);

    const fail = (
      step: 'install' | 'restart' | 'enroll',
      code: string,
      message: string,
    ): GatewayRelayInstallState =>
      setState(key, {
        ...current,
        phase: 'failed',
        steps: { ...current.steps, [step]: 'error' },
        errorCode: code,
        errorMessage: message,
        technicalLog: appendLog(current.technicalLog, `[error:${step}] ${code}: ${message}`),
        updatedAtMs: nowFn(),
      });

    // Step 1: Install or enable plugin
    let installRes: PluginsManageInstallPayload | null = null;
    if (mode === 'install_and_bind') {
      const client = deps.getClient(initialGw.id);
      if (!client) {
        return fail('install', 'NO_CLIENT', deps.t('settings.notConnected'));
      }

      let inspectedSha = current.inspectedSha ?? undefined;
      let inspectedCapHash = current.inspectedCapabilityHash ?? undefined;
      const buildCapabilityConsent = () => {
        const consentSha = prevEntry?.state.consent?.sha || inspectedSha;
        const consentHash = prevEntry?.state.consent?.hash || inspectedCapHash;
        return opts?.acceptCapabilities && consentSha
          ? { sha: consentSha, ...(consentHash ? { hash: consentHash } : {}) }
          : undefined;
      };

      const recoverAsAlreadyInstalled = async (
        reasonLog: string,
        alreadyEnabledKnown: boolean,
      ): Promise<void> => {
        current = setState(key, {
          ...current,
          technicalLog: appendLog(current.technicalLog, reasonLog),
          updatedAtMs: nowFn(),
        });
        let dashboardMounted = false;
        try {
          const existingStatus = await probeDashboardStatus(initialGw.id);
          dashboardMounted = existingStatus !== null;
        // gate-degrade: 404/error means installed plugin is incomplete or needs update+restart
        } catch {
          dashboardMounted = false;
        }
        if (dashboardMounted) {
          current = setState(key, {
            ...current,
            technicalLog: appendLog(
              current.technicalLog,
              'dashboard api already mounted (/status 200); skipping update/restart',
            ),
            updatedAtMs: nowFn(),
          });
          installRes = { ok: true, restart_required: false };
          return;
        }

        await ensurePluginEnabledForInstall(client, alreadyEnabledKnown);
        current = setState(key, {
          ...current,
          technicalLog: appendLog(
            current.technicalLog,
            'existing plugin missing dashboard api (/status failed); running plugins.manage update',
          ),
          updatedAtMs: nowFn(),
        });

        let updateFailed = false;
        let updateRes: PluginsManageInstallPayload | null = null;
        try {
          updateRes = await client.request<PluginsManageInstallPayload>(
            'plugins.manage',
            {
              action: 'update',
              name: RELAY_PLUGIN_NAME,
              ...(opts?.acceptCapabilities ? { accept_capabilities: true } : {}),
              ...(opts?.force ? { force: true } : {}),
            },
            PLUGIN_MANAGE_TIMEOUT_MS,
          );
        } catch (updateErr) {
          if (isInstallTimeoutError(updateErr)) {
            let statusAliveAfterUpdate = false;
            try {
              statusAliveAfterUpdate = (await probeDashboardStatus(initialGw.id)) !== null;
            // gate-degrade: timeout recovery falls through to restart+probe if /status is still down
            } catch {
              statusAliveAfterUpdate = false;
            }
            installRes = { ok: true, restart_required: !statusAliveAfterUpdate };
            return;
          }
          updateFailed = true;
        }

        if (!updateFailed) {
          if (updateRes?.consent_required || updateRes?.scan_blocked) {
            installRes = updateRes;
            return;
          }
          if (updateRes?.ok !== false) {
            installRes = updateRes ?? { ok: true, restart_required: true };
            return;
          }
        }

        current = setState(key, {
          ...current,
          technicalLog: appendLog(
            current.technicalLog,
            'update failed on existing plugin; retrying install with force=true',
          ),
          updatedAtMs: nowFn(),
        });
        const capabilityConsent = buildCapabilityConsent();
        installRes = await client.request<PluginsManageInstallPayload>(
          'plugins.manage',
          {
            action: 'install',
            repo: RELAY_PLUGIN_REPO_URL,
            enable: true,
            force: true,
            ...(inspectedSha ? { inspected_sha: inspectedSha } : {}),
            ...(capabilityConsent ? { capability_consent: capabilityConsent } : {}),
          },
          PLUGIN_MANAGE_TIMEOUT_MS,
        );
      };

      try {
        if (pluginUpdate?.installed && pluginUpdate.pluginStatus === 'disabled') {
          current = setState(key, {
            ...current,
            technicalLog: appendLog(current.technicalLog, 'plugins.manage toggle enable=true'),
            updatedAtMs: nowFn(),
          });
          const toggleRes = await client.request<PluginsManageInstallPayload>(
            'plugins.manage',
            { action: 'toggle', name: RELAY_PLUGIN_NAME, enable: true },
            PLUGIN_MANAGE_TIMEOUT_MS,
          );
          if (toggleRes?.ok === false) {
            return fail('install', 'TOGGLE_FAILED', toggleRes.error || deps.t('settings.directInstallErrorGeneric'));
          }
          installRes = toggleRes ?? { ok: true, restart_required: true };
        } else {
          // Pre-check: if the plugin is already installed (e.g. previous install timed out after succeeding),
          // skip inspect/install and proceed directly to enable + /status probe + enroll.
          const preListed = await probeInstalledPluginViaList(client);
          if (preListed?.installed) {
            await recoverAsAlreadyInstalled(
              `plugin already installed on gateway (disabled=${preListed.disabled}); skipping install and continuing`,
              !preListed.disabled,
            );
          } else {
            if (!inspectedSha) {
              current = setState(key, {
                ...current,
                technicalLog: appendLog(current.technicalLog, `plugins.manage inspect ${RELAY_PLUGIN_REPO_URL}`),
                updatedAtMs: nowFn(),
              });
              const inspectRes = await client.request<PluginsManageInspectPayload>(
                'plugins.manage',
                { action: 'inspect', repo: RELAY_PLUGIN_REPO_URL },
                PLUGIN_MANAGE_TIMEOUT_MS,
              );
              if (inspectRes?.ok === false) {
                return fail('install', 'INSPECT_FAILED', inspectRes.error || deps.t('settings.directInstallErrorGeneric'));
              }
              inspectedSha = (inspectRes?.sha || inspectRes?.commit || '').trim() || undefined;
              inspectedCapHash = (inspectRes?.capability_hash || '').trim() || undefined;
              current = setState(key, {
                ...current,
                inspectedSha: inspectedSha ?? null,
                inspectedCapabilityHash: inspectedCapHash ?? null,
                technicalLog: appendLog(current.technicalLog, `inspect ok sha=${inspectedSha ?? 'none'}`),
                updatedAtMs: nowFn(),
              });
            }

            const capabilityConsent = buildCapabilityConsent();

            current = setState(key, {
              ...current,
              technicalLog: appendLog(current.technicalLog, 'plugins.manage install enable=true'),
              updatedAtMs: nowFn(),
            });
            try {
              installRes = await client.request<PluginsManageInstallPayload>(
                'plugins.manage',
                {
                  action: 'install',
                  repo: RELAY_PLUGIN_REPO_URL,
                  enable: true,
                  ...(inspectedSha ? { inspected_sha: inspectedSha } : {}),
                  ...(capabilityConsent ? { capability_consent: capabilityConsent } : {}),
                  ...(opts?.force ? { force: true } : {}),
                },
                PLUGIN_MANAGE_TIMEOUT_MS,
              );
            } catch (installErr) {
              const errMsg = installErr instanceof Error ? installErr.message : String(installErr ?? '');
              if (isPluginAlreadyExistsError(errMsg)) {
                await recoverAsAlreadyInstalled(
                  'install reported plugin already exists; ensuring enabled and continuing',
                  false,
                );
              } else if (isInstallTimeoutError(installErr)) {
                const postListed = await probeInstalledPluginViaList(client);
                let statusAlive = false;
                if (!postListed?.installed) {
                  try {
                    await probeDashboardStatus(initialGw.id);
                    statusAlive = true;
                  // gate-degrade: fallback probe only checks whether plugin API already mounted despite timeout
                  } catch {
                    statusAlive = false;
                  }
                }
                if (postListed?.installed || statusAlive) {
                  await recoverAsAlreadyInstalled(
                    'install timed out but plugin is present on gateway; continuing',
                    postListed ? !postListed.disabled : statusAlive,
                  );
                } else {
                  throw installErr;
                }
              } else {
                throw installErr;
              }
            }

            if (installRes?.ok === false && isPluginAlreadyExistsError(installRes.error)) {
              await recoverAsAlreadyInstalled(
                'install returned already exists; ensuring enabled and continuing',
                false,
              );
            }
          }
        }
      } catch (err) {
        const classified = classifyRelayEnrollError(err);
        return fail('install', classified.kind.toUpperCase(), classified.message);
      }

      if (disposed) return undefined;

      if (installRes?.consent_required) {
        const consent: GatewayRelayInstallConsent = {
          sha: installRes.sha || current.inspectedSha || '',
          ...(installRes.capability_hash || current.inspectedCapabilityHash
            ? { hash: installRes.capability_hash || current.inspectedCapabilityHash || undefined }
            : {}),
          deltaLines: installRes.delta_lines ?? [],
          ...(installRes.delta ? { delta: installRes.delta } : {}),
        };
        return setState(key, {
          ...current,
          phase: 'consent_required',
          consent,
          technicalLog: appendLog(current.technicalLog, 'install requires capability consent'),
          updatedAtMs: nowFn(),
        });
      }

      if (installRes?.scan_blocked) {
        const verdict = (installRes.scan_verdict || 'dangerous').toLowerCase();
        return setState(key, {
          ...current,
          phase: verdict === 'caution' ? 'scan_caution' : 'scan_blocked',
          scanVerdict: verdict,
          scanFindings: normalizeScanFindings(installRes.scan_findings),
          errorMessage: installRes.error ?? null,
          technicalLog: appendLog(current.technicalLog, `install scan_blocked verdict=${verdict}`),
          updatedAtMs: nowFn(),
        });
      }

      if (installRes?.ok === false) {
        return fail('install', 'INSTALL_FAILED', installRes.error || deps.t('settings.directInstallErrorGeneric'));
      }

      current = setState(key, {
        ...current,
        consent: undefined,
        scanVerdict: null,
        scanFindings: undefined,
        steps: { ...current.steps, install: 'done' },
        technicalLog: appendLog(current.technicalLog, 'install completed'),
        updatedAtMs: nowFn(),
      });
    }

    // Step 2: Restart Gateway if needed so dashboard_api is mounted
    let statusRes: PluginDashboardStatusPayload | null = null;
    let statusProbedOk = false;
    try {
      statusRes = await probeDashboardStatus(initialGw.id);
      statusProbedOk = true;
    // gate-degrade: 404 or transient error before restart indicates restart/reload is needed
    } catch {
      statusProbedOk = false;
    }

    const failedDashboardApis = installRes?.dashboard_api_failed ?? [];
    const needsRestart =
      Boolean(installRes?.restart_required) ||
      installRes?.gateway_reloaded === false ||
      failedDashboardApis.includes(RELAY_PLUGIN_NAME) ||
      !statusProbedOk;

    if (needsRestart) {
      current = setState(key, {
        ...current,
        phase: 'restarting',
        steps: { ...current.steps, restart: 'active' },
        technicalLog: appendLog(current.technicalLog, 'POST /api/gateway/restart'),
        updatedAtMs: nowFn(),
      });
      try {
        await deps.restProxy(initialGw.id, {
          method: 'POST',
          path: '/api/gateway/restart',
          noRetry: true,
        });
      } catch (err) {
        const classified = classifyRelayEnrollError(err);
        return fail('restart', classified.kind.toUpperCase(), classified.message);
      }

      const deadline = nowFn() + restartPollBudgetMs;
      let ready = false;
      while (!disposed && nowFn() <= deadline) {
        try {
          const actionRes = (await deps.restProxy(initialGw.id, {
            method: 'GET',
            path: '/api/actions/gateway-restart/status',
            noRetry: true,
          })) as RestartStatusPayload | null;
          if (isRestartFailurePayload(actionRes)) {
            return fail(
              'restart',
              'RESTART_FAILED',
              actionRes?.error || deps.t('settings.pluginUpdateRestartManualHint'),
            );
          }
        // gate-degrade: older gateways may omit restart status endpoint
        } catch {
          // ignore and rely on /status probe
        }

        try {
          statusRes = await probeDashboardStatus(initialGw.id);
          ready = true;
          break;
        // gate-degrade: gateway may briefly refuse connections during restart window
        } catch {
          // keep polling
        }
        await sleepCancellable(pollIntervalMs);
      }
      if (disposed) return undefined;
      if (!ready) {
        return fail('restart', 'RESTART_TIMEOUT', deps.t('settings.pluginUpdateRestartManualHint'));
      }
      current = setState(key, {
        ...current,
        steps: { ...current.steps, restart: 'done' },
        technicalLog: appendLog(current.technicalLog, 'gateway restart ready (/status 200)'),
        updatedAtMs: nowFn(),
      });
    } else {
      current = setState(key, {
        ...current,
        steps: { ...current.steps, restart: current.steps.restart === 'skipped' ? 'skipped' : 'done' },
        technicalLog: appendLog(current.technicalLog, 'dashboard api already mounted (/status 200)'),
        updatedAtMs: nowFn(),
      });
    }

    // Bust 30-min pluginUpdateService cache so UI reflects fresh installation immediately
    if (deps.pluginUpdateService) {
      try {
        await deps.pluginUpdateService.checkGateway(initialGw.id, { force: true });
      // gate-degrade: cache bust failure must not block enrollment
      } catch {
        // ignore
      }
    }

    // Step 3: Silent 60s pre-auth key & POST /enroll
    current = setState(key, {
      ...current,
      phase: 'enrolling',
      steps: { ...current.steps, enroll: 'active' },
      updatedAtMs: nowFn(),
    });

    if (statusRes?.enrolled === true && statusRes.instanceId) {
      return resolveAlreadyEnrolledOutcome(key, current, initialGw, statusRes, 'status-check');
    }

    if (!cloudCtx) {
      return fail('enroll', 'CLOUD_UNAVAILABLE', deps.t('settings.directInstallErrorGeneric'));
    }

    const expectedInstallId = (statusRes?.installId || initialGw.installId || '').trim() || undefined;
    current = setState(key, {
      ...current,
      technicalLog: appendLog(current.technicalLog, `requesting ${bindingCodeTtlSec}s binding code`),
      updatedAtMs: nowFn(),
    });
    const codeRes = await cloudCtx.createAutoEnrollBindingCode(bindingCodeTtlSec, expectedInstallId);
    if (!codeRes.ok || !codeRes.preAuthKey) {
      return fail('enroll', 'PRE_AUTH_FAILED', codeRes.message || deps.t('settings.cloudCreateCodeFailed'));
    }

    let enrollRes: PluginDashboardEnrollPayload | null = null;
    try {
      current = setState(key, {
        ...current,
        technicalLog: appendLog(current.technicalLog, `POST /api/plugins/${RELAY_PLUGIN_NAME}/enroll`),
        updatedAtMs: nowFn(),
      });
      const rawEnroll = await deps.restProxy(initialGw.id, {
        method: 'POST',
        path: `/api/plugins/${RELAY_PLUGIN_NAME}/enroll`,
        headers: {
          'X-Hermes-Flux-Enroll': '1',
          'Content-Type': 'application/json',
        },
        body: { pre_auth_key: codeRes.preAuthKey },
        noRetry: true,
      });
      enrollRes = (rawEnroll && typeof rawEnroll === 'object' ? (rawEnroll as PluginDashboardEnrollPayload) : null);
    } catch (err) {
      const classified = classifyRelayEnrollError(err);
      if (classified.kind === 'conflict_409') {
        let reStatus: PluginDashboardStatusPayload | null = null;
        try {
          reStatus = await probeDashboardStatus(initialGw.id);
        // gate-degrade: proceed with conflict display if re-probe fails
        } catch {
          reStatus = null;
        }
        return resolveAlreadyEnrolledOutcome(key, current, initialGw, reStatus, 'enroll-409');
      }
      if (classified.kind === 'passwordless_remote') {
        return fail('enroll', 'PASSWORDLESS_REMOTE_FORBIDDEN', deps.t('settings.directInstallPasswordlessRemote'));
      }
      return fail('enroll', classified.kind.toUpperCase(), classified.message);
    }

    const enrolledInstallId = (enrollRes?.installId || expectedInstallId || '').trim() || undefined;
    const enrolledInstanceId = (enrollRes?.instanceId || '').trim() || undefined;

    if (enrolledInstallId && cloudCtx.persistLocalInstallId) {
      cloudCtx.persistLocalInstallId(initialGw.id, enrolledInstallId);
      const nextKey = buildRelayInstallTargetKey({
        id: initialGw.id,
        installId: enrolledInstallId,
        url: initialGw.url,
      });
      key = rekeyStateIfNeeded(key, nextKey, current);
    }

    try {
      await cloudCtx.refreshCloudInstances();
    // gate-degrade: enrollment already succeeded on gateway; UI will reconcile on next refresh
    } catch {
      // ignore transient refresh failure
    }

    if (enrolledInstanceId) {
      await syncLocalEndpointsIfNeeded(enrolledInstanceId, localEndpointsSnapshot, localRoutePolicy);
    }

    const migratedGw = resolveGateway(initialGw.id, key);
    current = setState(key, {
      ...current,
      targetKey: key,
      gatewayId: migratedGw?.id ?? initialGw.id,
      phase: 'done',
      steps: { ...current.steps, enroll: 'done' },
      enrolledInstanceId: enrolledInstanceId ?? null,
      enrolledInstallId: enrolledInstallId ?? null,
      errorCode: null,
      errorMessage: null,
      technicalLog: appendLog(current.technicalLog, `enroll ok instanceId=${enrolledInstanceId ?? 'unknown'}`),
      updatedAtMs: nowFn(),
    });
    return current;
  };

  const runExclusive = async (
    gatewayId: string,
    opts?: { acceptCapabilities?: boolean; force?: boolean },
  ): Promise<GatewayRelayInstallState | undefined> => {
    const existingEntry = findStateEntryByGatewayId(gatewayId);
    const gw = resolveGateway(gatewayId, existingEntry?.key);
    const lockKey = existingEntry?.key ?? (gw ? buildRelayInstallTargetKey(gw) : `gw:${gatewayId}`);
    const running = inFlight.get(lockKey);
    if (running) return running;
    const task = execute(gatewayId, opts);
    inFlight.set(lockKey, task);
    try {
      return await task;
    } finally {
      if (inFlight.get(lockKey) === task) {
        inFlight.delete(lockKey);
      }
    }
  };

  return {
    bindCloudContext(ctx) {
      cloudCtx = ctx;
    },
    getStateForGateway(gw) {
      const k = buildRelayInstallTargetKey(gw);
      return states.get(k);
    },
    getStatesMap: () => states,
    startInstall: (gatewayId, opts) => runExclusive(gatewayId, opts),
    confirmInstall: (gatewayId, opts) => runExclusive(gatewayId, opts),
    retry: (gatewayId) => {
      const existing = findStateEntryByGatewayId(gatewayId);
      const acceptCap = Boolean(existing?.state.consent);
      return runExclusive(gatewayId, acceptCap ? { acceptCapabilities: true } : undefined);
    },
    reset(gatewayId) {
      const existing = findStateEntryByGatewayId(gatewayId);
      if (existing) {
        states.delete(existing.key);
        deps.onStateChange();
      }
    },
    dispose() {
      disposed = true;
      for (const [id, resolve] of activeTimers) {
        clearTimeout(id);
        resolve();
      }
      activeTimers.clear();
      inFlight.clear();
    },
  };
}

export function persistGatewayInstallId(
  configs: readonly GatewayInstanceConfig[],
  gatewayId: string,
  installId: string,
): { configs: GatewayInstanceConfig[]; changed: boolean } {
  const cleanId = installId.trim();
  if (!cleanId) return { configs: [...configs], changed: false };
  let changed = false;
  const next = configs.map((c) => {
    if (c.id !== gatewayId) return c;
    if (c.installId === cleanId) return c;
    changed = true;
    return { ...c, installId: cleanId };
  });
  return { configs: next, changed };
}
