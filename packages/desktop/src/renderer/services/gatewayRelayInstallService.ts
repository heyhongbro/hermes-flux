import {
  PLUGIN_MANAGE_TIMEOUT_MS,
  RELAY_PLUGIN_NAME,
  RELAY_PLUGIN_REPO_URL,
  buildRelayInstallTargetKey,
  classifyRelayEnrollError,
  compareSemver,
  evaluatePluginUpdateFromGatewayData,
  fetchLatestPluginManifest,
  isDirectRelayInstallEligible,
  isPluginStatusDisabled,
  isRelaySyntheticUrl,
  isValidSemver,
  normalizeGatewayOriginUrl,
  normalizeScanFindings,
  type AgentPluginRow,
  type GatewayEndpointConfig,
  type GatewayInstanceConfig,
  type GatewayPluginUpdateState,
  type GatewayRelayInstallConsent,
  type GatewayRelayInstallMode,
  type GatewayRelayInstallState,
  type GatewayRestProxyRequest,
  type GatewayRoutePolicy,
  type PluginCheckRow,
  type PluginLatestManifestInfo,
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
  readonly waitForGatewayReady?: (gatewayId: string, timeoutMs: number) => Promise<boolean>;
  readonly onGatewayRestartCompleted?: (gatewayId: string) => void;
  readonly fetchLatestManifest?: () => Promise<PluginLatestManifestInfo | null>;
  readonly onStateChange: () => void;
  readonly t: (key: I18nKey, params?: Record<string, string | number>) => string;
  readonly now?: () => number;
  readonly pollIntervalMs?: number;
  readonly restartPollBudgetMs?: number;
  readonly toggleTimeoutMs?: number;
  readonly bindingCodeTtlSec?: number;
}

const PLUGIN_TOGGLE_TIMEOUT_MS = 12_000;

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
  readonly capabilities?: { readonly hash?: string; readonly delta_lines?: readonly string[]; readonly delta?: Readonly<Record<string, readonly string[]>> };
  readonly delta_lines?: readonly string[];
  readonly delta?: Readonly<Record<string, readonly string[]>>;
  readonly error?: string;
}

interface PluginsManageInstallPayload {
  readonly ok?: boolean;
  readonly unchanged?: boolean;
  readonly restart_required?: boolean;
  readonly gateway_reloaded?: boolean;
  readonly dashboard_api_failed?: readonly string[];
  readonly activation?: { readonly dashboard_api_failed?: readonly string[] };
  readonly consent_required?: boolean;
  readonly sha?: string;
  readonly capability_hash?: string;
  readonly capabilities?: { readonly hash?: string };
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
  readonly pluginVersion?: string | null;
}

interface PluginDashboardEnrollPayload {
  readonly ok?: boolean;
  readonly instanceId?: string | null;
  readonly installId?: string | null;
  readonly rebound?: boolean;
  readonly previousInstanceId?: string | null;
  readonly detail?: string;
}

interface RestartStatusPayload {
  readonly running?: boolean;
  readonly exit_code?: number | null;
  readonly error?: string | null;
  readonly output?: string | null;
}

interface ListedPluginEntry extends Partial<AgentPluginRow> {
  readonly name?: string;
  readonly key?: string;
  readonly id?: string;
  readonly slug?: string;
  readonly enabled?: boolean;
  readonly disabled?: boolean;
  readonly status?: string;
}

interface PluginsManageListPayload {
  readonly plugins?: readonly ListedPluginEntry[];
  readonly items?: readonly ListedPluginEntry[];
  readonly check_results?: readonly PluginCheckRow[];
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

function collectDashboardApiFailures(res: PluginsManageInstallPayload | null): string[] {
  if (!res) return [];
  return [...(res.dashboard_api_failed ?? []), ...(res.activation?.dashboard_api_failed ?? [])];
}

function extractCapabilityHash(
  payload?: { readonly capability_hash?: string; readonly capabilities?: { readonly hash?: string } } | null,
): string | undefined {
  const raw = payload?.capabilities?.hash || payload?.capability_hash || '';
  return raw.trim() || undefined;
}

async function probeInstalledPluginViaList(
  client: PluginUpdateRpcClient,
): Promise<{ installed: boolean; disabled: boolean; row?: ListedPluginEntry } | null> {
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
      const candidates = [item.name, item.key, item.id, item.slug, item.catalog_name];
      return candidates.some(
        (raw) => typeof raw === 'string' && raw.trim().toLowerCase() === RELAY_PLUGIN_NAME,
      );
    });
    if (!hit) return { installed: false, disabled: false };
    const statusLower = String(hit.status ?? '').toLowerCase();
    const disabled = hit.enabled === false || hit.disabled === true || isPluginStatusDisabled(statusLower);
    return { installed: true, disabled, row: hit };
  // gate-degrade: older gateways may not support plugins.manage list action during pre-check or timeout recovery
  } catch {
    return null;
  }
}

async function ensurePluginEnabledForInstall(
  client: PluginUpdateRpcClient,
  alreadyEnabledKnown: boolean,
  pluginKey?: string,
  timeoutMs = PLUGIN_TOGGLE_TIMEOUT_MS,
): Promise<boolean> {
  if (alreadyEnabledKnown) return false;
  try {
    const res = await client.request<PluginsManageInstallPayload>(
      'plugins.manage',
      { action: 'toggle', name: RELAY_PLUGIN_NAME, key: pluginKey || RELAY_PLUGIN_NAME, enable: true },
      timeoutMs,
    );
    return Boolean(res?.restart_required);
  // gate-degrade: toggle enable is best-effort after already-installed detection; /status probe below verifies activation
  } catch {
    return false;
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
  const toggleTimeoutMs = deps.toggleTimeoutMs ?? PLUGIN_TOGGLE_TIMEOUT_MS;
  const bindingCodeTtlSec = deps.bindingCodeTtlSec ?? 60;
  const fetchManifestFn = deps.fetchLatestManifest ?? (() => fetchLatestPluginManifest());

  let cloudCtx: RelayInstallCloudBindingContext | null = null;
  const states = new Map<string, GatewayRelayInstallState>();
  const inFlight = new Map<string, Promise<GatewayRelayInstallState | undefined>>();
  const inFlightGatewayIds = new Map<string, Promise<GatewayRelayInstallState | undefined>>();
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
    return res && typeof res === 'object' ? (res as PluginDashboardStatusPayload) : null;
  };

  const probeLivePluginUpdateNeed = async (
    client: PluginUpdateRpcClient,
    gatewayId: string,
    row?: ListedPluginEntry,
  ): Promise<{ checked: boolean; updateAvailable: boolean; provenanceClass: string; latestVersion: string | null }> => {
    let checkRow: PluginCheckRow | null = null;
    let checkOk = false;
    try {
      const checkRes = await client.request<PluginsManageListPayload>(
        'plugins.manage',
        { action: 'check' },
        15_000,
      );
      checkRow = checkRes?.check_results?.find((entry) => entry.name === RELAY_PLUGIN_NAME) ?? null;
      checkOk = true;
    // gate-degrade: offline or unsupported check action falls back to manifest/row signals without blocking bind
    } catch {
      checkRow = null;
      checkOk = false;
    }

    let latestManifest: PluginLatestManifestInfo | null = null;
    try {
      latestManifest = await fetchManifestFn();
    // gate-degrade: air-gapped gateways cannot reach latest.json; proceed using local check/row metadata
    } catch {
      latestManifest = null;
    }

    const evaluated = evaluatePluginUpdateFromGatewayData({
      gatewayId,
      row,
      checkRow,
      legacyDetected: false,
      latestManifest,
      nowMs: nowFn(),
    });
    return {
      checked: checkOk || latestManifest !== null,
      updateAvailable: evaluated.updateAvailable,
      provenanceClass: evaluated.provenanceClass,
      latestVersion: evaluated.latestVersion ?? evaluated.latestSha ?? null,
    };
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

  const finalizeOwnedOutcome = async (
    key: string,
    base: GatewayRelayInstallState,
    gw: RelayInstallGatewayDescriptor,
    enrolledId: string,
    enrolledInstallId: string | undefined,
    localEndpointsSnapshot: readonly GatewayEndpointConfig[],
    localRoutePolicy: GatewayRoutePolicy | undefined,
    logLine: string,
  ): Promise<GatewayRelayInstallState> => {
    let nextKey = key;
    if (enrolledInstallId && cloudCtx?.persistLocalInstallId) {
      cloudCtx.persistLocalInstallId(gw.id, enrolledInstallId);
      const candidateKey = buildRelayInstallTargetKey({
        id: gw.id,
        installId: enrolledInstallId,
        url: gw.url,
      });
      nextKey = rekeyStateIfNeeded(nextKey, candidateKey, base);
    }
    await syncLocalEndpointsIfNeeded(enrolledId, localEndpointsSnapshot, localRoutePolicy);
    const migratedGw = resolveGateway(gw.id, nextKey);
    return setState(nextKey, {
      ...base,
      targetKey: nextKey,
      gatewayId: migratedGw?.id ?? gw.id,
      phase: 'done',
      pendingStep1Action: null,
      steps: { ...base.steps, enroll: 'done' },
      enrolledInstanceId: enrolledId,
      enrolledInstallId: enrolledInstallId ?? null,
      errorCode: null,
      errorMessage: null,
      technicalLog: appendLog(base.technicalLog, logLine),
      updatedAtMs: nowFn(),
    });
  };

  const resolveAlreadyEnrolledOutcome = async (
    key: string,
    base: GatewayRelayInstallState,
    gw: RelayInstallGatewayDescriptor,
    statusInfo: PluginDashboardStatusPayload | null,
    localEndpointsSnapshot: readonly GatewayEndpointConfig[],
    localRoutePolicy: GatewayRoutePolicy | undefined,
    logPrefix: string,
  ): Promise<GatewayRelayInstallState> => {
    const enrolledId = (statusInfo?.instanceId ?? '').trim();
    const enrolledInstallId = (statusInfo?.installId ?? gw.installId ?? '').trim() || undefined;
    if (cloudCtx) {
      try {
        await cloudCtx.refreshCloudInstances();
      // gate-degrade: ownership check falls back to cached cloud instance set if refresh fails transiently
      } catch {
        // ignore transient refresh failure for legacy 409 display
      }
    }
    const owned = Boolean(enrolledId && cloudCtx?.getCloudInstanceIds().has(enrolledId));
    if (owned) {
      return finalizeOwnedOutcome(
        key,
        base,
        gw,
        enrolledId,
        enrolledInstallId,
        localEndpointsSnapshot,
        localRoutePolicy,
        `${logPrefix}: already enrolled to current account (${enrolledId})`,
      );
    }
    return setState(key, {
      ...base,
      phase: 'conflict_409',
      pendingStep1Action: null,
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
    const pendingResumeAction = prevEntry?.state.pendingStep1Action ?? null;
    const initialMode: GatewayRelayInstallMode =
      pendingResumeAction !== null ? 'install_and_bind' : (prevEntry?.state.mode ?? eligibility.mode);
    const localEndpointsSnapshot = buildLocalEndpointsSnapshot(initialGw);
    const localRoutePolicy = initialGw.routePolicy;

    let current: GatewayRelayInstallState = {
      targetKey: key,
      gatewayId: initialGw.id,
      mode: initialMode,
      phase: 'installing',
      pendingStep1Action: pendingResumeAction,
      steps: { install: 'active', restart: 'pending', enroll: 'pending' },
      inspectedSha: prevEntry?.state.inspectedSha ?? null,
      inspectedCapabilityHash: prevEntry?.state.inspectedCapabilityHash ?? null,
      consent: prevEntry?.state.consent,
      technicalLog: prevEntry?.state.technicalLog ?? [],
      updatedAtMs: nowFn(),
    };
    setState(key, current);

    const promoteToInstallAndBind = (): void => {
      if (current.mode !== 'install_and_bind') {
        current = setState(key, {
          ...current,
          mode: 'install_and_bind',
          updatedAtMs: nowFn(),
        });
      }
    };

    const fail = (
      step: 'install' | 'restart' | 'enroll',
      code: string,
      message: string,
    ): GatewayRelayInstallState =>
      setState(key, {
        ...current,
        phase: 'failed',
        pendingStep1Action: null,
        steps: { ...current.steps, [step]: 'error' },
        errorCode: code,
        errorMessage: message,
        technicalLog: appendLog(current.technicalLog, `[error:${step}] ${code}: ${message}`),
        updatedAtMs: nowFn(),
      });

    // Step 1: Always run live plugin detection -> install if missing, enable if disabled,
    // silently auto-update if outdated (or missing /status), or fast-skip if latest & /status 200.
    let installRes: PluginsManageInstallPayload | null = null;
    let preRestartStatus: PluginDashboardStatusPayload | null = null;
    let preRestartStatusOk = false;
    let preRestartPluginVersion: string | null = null;
    let toggleRestartRequired = false;
    let didRunUpdate = false;
    let skippedStep1And2 = false;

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

    const runInspect = async (): Promise<boolean> => {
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
        fail('install', 'INSPECT_FAILED', inspectRes.error || deps.t('settings.directInstallErrorGeneric'));
        return false;
      }
      inspectedSha = (inspectRes?.sha || inspectRes?.commit || '').trim() || undefined;
      inspectedCapHash = extractCapabilityHash(inspectRes);
      current = setState(key, {
        ...current,
        inspectedSha: inspectedSha ?? null,
        inspectedCapabilityHash: inspectedCapHash ?? null,
        technicalLog: appendLog(current.technicalLog, `inspect ok sha=${inspectedSha ?? 'none'}`),
        updatedAtMs: nowFn(),
      });
      return true;
    };

    const runUpdateWithFallback = async (alreadyEnabledKnown: boolean, pluginKey?: string): Promise<boolean> => {
      promoteToInstallAndBind();
      didRunUpdate = true;
      if (!alreadyEnabledKnown) {
        toggleRestartRequired =
          (await ensurePluginEnabledForInstall(client, false, pluginKey, toggleTimeoutMs)) || toggleRestartRequired;
      }
      current = setState(key, {
        ...current,
        pendingStep1Action: 'update',
        technicalLog: appendLog(current.technicalLog, 'plugins.manage update'),
        updatedAtMs: nowFn(),
      });

      let updateFailed = false;
      let updateErrMsg = '';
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
            const st = await probeDashboardStatus(initialGw.id);
            statusAliveAfterUpdate = st !== null;
            if (statusAliveAfterUpdate) {
              preRestartStatus = st;
            }
          // gate-degrade: timeout recovery falls through to restart+probe if /status is still down
          } catch {
            statusAliveAfterUpdate = false;
          }
          installRes = { ok: true, restart_required: !statusAliveAfterUpdate };
          return true;
        }
        updateFailed = true;
        updateErrMsg = updateErr instanceof Error ? updateErr.message : String(updateErr ?? '');
      }

      if (!updateFailed) {
        if (updateRes?.consent_required || updateRes?.scan_blocked) {
          installRes = updateRes;
          return true;
        }
        if (updateRes?.ok !== false) {
          installRes = updateRes ?? { ok: true, restart_required: true };
          return true;
        }
        updateErrMsg = updateRes.error ?? '';
      }

      current = setState(key, {
        ...current,
        pendingStep1Action: 'install',
        technicalLog: appendLog(
          current.technicalLog,
          `update failed on existing plugin${updateErrMsg ? ` (${updateErrMsg})` : ''}; inspecting and retrying install with force=true`,
        ),
        updatedAtMs: nowFn(),
      });
      if (!inspectedSha) {
        const inspectedOk = await runInspect();
        if (!inspectedOk) return false;
      }
      const capabilityConsent = buildCapabilityConsent();
      let forceInstallErrMsg = '';
      try {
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
      } catch (forceInstallErr) {
        forceInstallErrMsg = forceInstallErr instanceof Error ? forceInstallErr.message : String(forceInstallErr ?? '');
        if (!isPluginAlreadyExistsError(forceInstallErrMsg)) throw forceInstallErr;
        installRes = { ok: false, error: forceInstallErrMsg };
      }

      if (installRes?.ok === false && isPluginAlreadyExistsError(installRes.error ?? forceInstallErrMsg)) {
        current = setState(key, {
          ...current,
          technicalLog: appendLog(
            current.technicalLog,
            'install force=true still reported already exists; removing old plugin directory and reinstalling',
          ),
          updatedAtMs: nowFn(),
        });
        let removeRes: PluginsManageInstallPayload | null = null;
        let removeErrMsg = '';
        try {
          removeRes = await client.request<PluginsManageInstallPayload>(
            'plugins.manage',
            { action: 'remove', name: RELAY_PLUGIN_NAME },
            PLUGIN_MANAGE_TIMEOUT_MS,
          );
        } catch (removeErr) {
          removeErrMsg = removeErr instanceof Error ? removeErr.message : String(removeErr ?? '');
          removeRes = { ok: false, error: removeErrMsg };
        }
        if (removeRes?.ok !== false) {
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
          return true;
        }
        let mounted = preRestartStatusOk;
        if (!mounted) {
          try {
            const st = await probeDashboardStatus(initialGw.id);
            mounted = st !== null;
            if (mounted) {
              preRestartStatus = st;
              preRestartStatusOk = true;
              preRestartPluginVersion = st?.pluginVersion ?? null;
            }
          // gate-degrade: 404/error means existing plugin cannot be reused for enroll
          } catch {
            mounted = false;
          }
        }
        if (mounted) {
          current = setState(key, {
            ...current,
            technicalLog: appendLog(
              current.technicalLog,
              'remove failed but /status is mounted; proceeding to enroll with existing plugin',
            ),
            updatedAtMs: nowFn(),
          });
          installRes = { ok: true, restart_required: toggleRestartRequired };
          return true;
        }
        installRes = {
          ok: false,
          error: removeRes?.error || removeErrMsg || installRes.error || deps.t('settings.directInstallErrorGeneric'),
        };
      }
      return true;
    };

    const runFreshInstall = async (): Promise<boolean> => {
      promoteToInstallAndBind();
      current = setState(key, { ...current, pendingStep1Action: 'install', updatedAtMs: nowFn() });
      if (!inspectedSha) {
        const inspectedOk = await runInspect();
        if (!inspectedOk) return false;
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
          let mounted = false;
          try {
            const st = await probeDashboardStatus(initialGw.id);
            mounted = st !== null;
            if (mounted) {
              preRestartStatus = st;
              preRestartStatusOk = true;
              preRestartPluginVersion = st?.pluginVersion ?? null;
            }
          // gate-degrade: 404/error means existing plugin needs update+restart
          } catch {
            mounted = false;
          }
          if (mounted) {
            installRes = { ok: true, restart_required: false };
            return true;
          }
          return runUpdateWithFallback(false);
        }
        if (isInstallTimeoutError(installErr)) {
          const postListed = await probeInstalledPluginViaList(client);
          let statusAlive = false;
          try {
            const st = await probeDashboardStatus(initialGw.id);
            statusAlive = st !== null;
            if (statusAlive) {
              preRestartStatus = st;
              preRestartStatusOk = true;
              preRestartPluginVersion = st?.pluginVersion ?? null;
            }
          // gate-degrade: fallback probe only checks whether plugin API already mounted despite timeout
          } catch {
            statusAlive = false;
          }
          if (postListed?.installed || statusAlive) {
            if (statusAlive) {
              installRes = { ok: true, restart_required: false };
              return true;
            }
            return runUpdateWithFallback(postListed ? !postListed.disabled : false);
          }
        }
        throw installErr;
      }

      if (installRes?.ok === false && isPluginAlreadyExistsError(installRes.error)) {
        let mounted = false;
        try {
          const st = await probeDashboardStatus(initialGw.id);
          mounted = st !== null;
          if (mounted) {
            preRestartStatus = st;
            preRestartStatusOk = true;
            preRestartPluginVersion = st?.pluginVersion ?? null;
          }
        // gate-degrade: 404/error means existing plugin needs update+restart
        } catch {
          mounted = false;
        }
        if (mounted) {
          installRes = { ok: true, restart_required: false };
          return true;
        }
        return runUpdateWithFallback(false);
      }
      return true;
    };

    try {
      // Probe existing /status before any Step 1 mutations so Step 2 knows whether
      // an HTTP 200 could come from a dying pre-restart process.
      try {
        preRestartStatus = await probeDashboardStatus(initialGw.id);
        preRestartStatusOk = preRestartStatus !== null;
        preRestartPluginVersion = preRestartStatus?.pluginVersion ?? null;
      // gate-degrade: missing /status indicates plugin is absent or older than dashboard_api
      } catch {
        preRestartStatus = null;
        preRestartStatusOk = false;
        preRestartPluginVersion = null;
      }

      if (pendingResumeAction === 'update') {
        const ok = await runUpdateWithFallback(true);
        if (!ok) return states.get(key);
      } else if (pendingResumeAction === 'install') {
        const ok = await runFreshInstall();
        if (!ok) return states.get(key);
      } else {
        const preListed = await probeInstalledPluginViaList(client);
        const treatAsInstalled = Boolean(preListed?.installed) || (preListed === null && preRestartStatusOk);
        if (!treatAsInstalled) {
          const ok = await runFreshInstall();
          if (!ok) return states.get(key);
        } else {
          const isDisabled = Boolean(preListed?.disabled);
          const pluginKey = (preListed?.row?.key ?? '').trim() || RELAY_PLUGIN_NAME;
          const tryHotMountStatus = async (logLine: string): Promise<void> => {
            try {
              const st = await probeDashboardStatus(initialGw.id);
              if (st !== null) {
                preRestartStatus = st;
                preRestartStatusOk = true;
                preRestartPluginVersion = st.pluginVersion ?? null;
                current = setState(key, {
                  ...current,
                  technicalLog: appendLog(current.technicalLog, logLine),
                  updatedAtMs: nowFn(),
                });
              }
            // gate-degrade: hot-mount probe failure keeps preRestartStatusOk=false so flow falls back to update/restart
            } catch {
              // ignore and keep preRestartStatusOk false
            }
          };

          if (isDisabled) {
            promoteToInstallAndBind();
            current = setState(key, {
              ...current,
              technicalLog: appendLog(current.technicalLog, 'plugins.manage toggle enable=true'),
              updatedAtMs: nowFn(),
            });
            let toggleRes: PluginsManageInstallPayload | null = null;
            try {
              toggleRes = await client.request<PluginsManageInstallPayload>(
                'plugins.manage',
                { action: 'toggle', name: RELAY_PLUGIN_NAME, key: pluginKey, enable: true },
                toggleTimeoutMs,
              );
            } catch (toggleErr) {
              if (!isInstallTimeoutError(toggleErr)) throw toggleErr;
              await tryHotMountStatus('toggle timed out; post-timeout /status 200 (hot-mounted)');
              const postListed = preRestartStatusOk ? null : await probeInstalledPluginViaList(client);
              if (preRestartStatusOk || (postListed?.installed && !postListed.disabled)) {
                current = setState(key, {
                  ...current,
                  technicalLog: appendLog(
                    current.technicalLog,
                    'toggle timed out waiting for gateway reload, but plugin is enabled; continuing automatically',
                  ),
                  updatedAtMs: nowFn(),
                });
                toggleRes = { ok: true, restart_required: !preRestartStatusOk };
              } else {
                throw toggleErr;
              }
            }
            if (toggleRes?.ok === false) {
              return fail('install', 'TOGGLE_FAILED', toggleRes.error || deps.t('settings.directInstallErrorGeneric'));
            }
            toggleRestartRequired = Boolean(toggleRes?.restart_required);
            if (!preRestartStatusOk) {
              await tryHotMountStatus('post-toggle /status 200 (hot-mounted)');
            }
          } else if (!preRestartStatusOk) {
            toggleRestartRequired =
              (await ensurePluginEnabledForInstall(client, false, pluginKey, toggleTimeoutMs)) || toggleRestartRequired;
            await tryHotMountStatus('defense-in-depth toggle enable=true -> /status 200');
          }

          const updateProbe = await probeLivePluginUpdateNeed(client, initialGw.id, preListed?.row);
          current = setState(key, {
            ...current,
            technicalLog: appendLog(
              current.technicalLog,
              `live check: installed=true status=${preListed?.row?.status ?? 'none'} disabled=${isDisabled} status200=${preRestartStatusOk} updateAvailable=${updateProbe.updateAvailable} checked=${updateProbe.checked}`,
            ),
            updatedAtMs: nowFn(),
          });

          const needsUpdate = updateProbe.updateAvailable || !preRestartStatusOk;
          if (!needsUpdate && preRestartStatusOk && !toggleRestartRequired) {
            skippedStep1And2 = true;
            current = setState(key, {
              ...current,
              pendingStep1Action: null,
              steps: {
                ...current.steps,
                install: isDisabled ? 'done' : (current.mode === 'bind_only' ? 'skipped' : 'done'),
                restart: 'skipped',
              },
              technicalLog: appendLog(
                current.technicalLog,
                'plugin already installed, enabled, up-to-date, and /status 200; skipping install/update/restart',
              ),
              updatedAtMs: nowFn(),
            });
          } else if (needsUpdate) {
            const ok = await runUpdateWithFallback(true, pluginKey);
            if (!ok) return states.get(key);
          } else {
            installRes = { ok: true, restart_required: toggleRestartRequired || !preRestartStatusOk };
          }
        }
      }
    } catch (err) {
      const classified = classifyRelayEnrollError(err);
      return fail('install', classified.kind.toUpperCase(), classified.message);
    }

    if (disposed) return undefined;

    if (!skippedStep1And2) {
      if (installRes?.consent_required) {
        const consent: GatewayRelayInstallConsent = {
          sha: installRes.sha || current.inspectedSha || '',
          ...(extractCapabilityHash(installRes) || current.inspectedCapabilityHash
            ? { hash: extractCapabilityHash(installRes) || current.inspectedCapabilityHash || undefined }
            : {}),
          deltaLines: installRes.delta_lines ?? [],
          ...(installRes.delta ? { delta: installRes.delta } : {}),
        };
        return setState(key, {
          ...current,
          phase: 'consent_required',
          consent,
          technicalLog: appendLog(current.technicalLog, 'install/update requires capability consent'),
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
          technicalLog: appendLog(current.technicalLog, `install/update scan_blocked verdict=${verdict}`),
          updatedAtMs: nowFn(),
        });
      }

      if (installRes?.ok === false) {
        return fail('install', 'INSTALL_FAILED', installRes.error || deps.t('settings.directInstallErrorGeneric'));
      }

      current = setState(key, {
        ...current,
        pendingStep1Action: null,
        consent: undefined,
        scanVerdict: null,
        scanFindings: undefined,
        steps: { ...current.steps, install: 'done' },
        technicalLog: appendLog(current.technicalLog, didRunUpdate ? 'update completed' : 'install completed'),
        updatedAtMs: nowFn(),
      });
    }

    // Step 2: Restart Gateway when needed so the new plugin code & dashboard_api are mounted
    let statusRes: PluginDashboardStatusPayload | null = preRestartStatus;
    let statusProbedOk = preRestartStatusOk;
    if (!skippedStep1And2) {
      try {
        statusRes = await probeDashboardStatus(initialGw.id);
        statusProbedOk = statusRes !== null;
      // gate-degrade: 404 or transient error before restart indicates restart/reload is needed
      } catch {
        statusProbedOk = false;
      }

      const failedDashboardApis = collectDashboardApiFailures(installRes);
      const updateWasUnchanged = didRunUpdate && installRes?.unchanged === true;
      const baseNeedsRestart = updateWasUnchanged && statusProbedOk && !toggleRestartRequired
        ? false
        : Boolean(installRes?.restart_required) ||
          installRes?.gateway_reloaded === false ||
          failedDashboardApis.includes(RELAY_PLUGIN_NAME) ||
          !statusProbedOk ||
          (didRunUpdate && !updateWasUnchanged);

      let staleGatewayRegistry = false;
      const diskVersion = (statusRes?.pluginVersion ?? '').trim();
      if (!baseNeedsRestart && statusProbedOk && diskVersion && isValidSemver(diskVersion)) {
        const postStep1Listed = await probeInstalledPluginViaList(client);
        const listedVersion = (postStep1Listed?.row?.version ?? '').trim();
        if (listedVersion && isValidSemver(listedVersion) && compareSemver(diskVersion, listedVersion) > 0) {
          staleGatewayRegistry = true;
          current = setState(key, {
            ...current,
            technicalLog: appendLog(
              current.technicalLog,
              `plugins.manage list still reports stale version ${listedVersion} vs /status ${diskVersion}; forcing gateway restart`,
            ),
            updatedAtMs: nowFn(),
          });
        }
      }
      const needsRestart = baseNeedsRestart || staleGatewayRegistry;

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
        let restartActionCompleted = false;
        let sawDowntime = false;
        while (!disposed && nowFn() <= deadline) {
          let actionRunning = false;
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
            if (actionRes?.running === true) {
              actionRunning = true;
            } else if (actionRes?.running === false && actionRes.exit_code === 0) {
              restartActionCompleted = true;
            }
          // gate-degrade: older gateways may omit restart status endpoint
          } catch {
            // ignore and rely on /status transition
          }

          if (actionRunning) {
            await sleepCancellable(pollIntervalMs);
            continue;
          }

          try {
            const polledStatus = await probeDashboardStatus(initialGw.id);
            const versionChanged =
              Boolean(preRestartPluginVersion) &&
              Boolean(polledStatus?.pluginVersion) &&
              polledStatus?.pluginVersion !== preRestartPluginVersion;
            if (!statusProbedOk || restartActionCompleted || sawDowntime || versionChanged) {
              statusRes = polledStatus;
              ready = true;
              break;
            }
          // gate-degrade: gateway may briefly refuse connections during restart window
          } catch {
            sawDowntime = true;
          }
          await sleepCancellable(pollIntervalMs);
        }
        if (disposed) return undefined;
        if (!ready) {
          current = setState(key, {
            ...current,
            technicalLog: appendLog(
              current.technicalLog,
              `restart poll timed out (restartActionCompleted=${restartActionCompleted} sawDowntime=${sawDowntime} preStatus200=${preRestartStatusOk})`,
            ),
            updatedAtMs: nowFn(),
          });
          return fail('restart', 'RESTART_TIMEOUT', deps.t('settings.pluginUpdateRestartManualHint'));
        }
        current = setState(key, {
          ...current,
          steps: { ...current.steps, restart: 'done' },
          technicalLog: appendLog(current.technicalLog, 'gateway restart ready (/status 200)'),
          updatedAtMs: nowFn(),
        });
        deps.onGatewayRestartCompleted?.(initialGw.id);
        if (deps.waitForGatewayReady) {
          await deps.waitForGatewayReady(initialGw.id, Math.min(restartPollBudgetMs, 15_000));
          if (disposed) return undefined;
        }
        const targetDiskVer = (statusRes?.pluginVersion ?? '').trim();
        if (targetDiskVer && isValidSemver(targetDiskVer)) {
          const postClient = deps.getClient(initialGw.id);
          if (postClient) {
            const postRestartListed = await probeInstalledPluginViaList(postClient);
            const postVer = (postRestartListed?.row?.version ?? '').trim();
            if (postVer && isValidSemver(postVer) && compareSemver(targetDiskVer, postVer) > 0) {
              current = setState(key, {
                ...current,
                technicalLog: appendLog(
                  current.technicalLog,
                  `post-restart plugins.manage list still reports stale version ${postVer} vs /status ${targetDiskVer}`,
                ),
                updatedAtMs: nowFn(),
              });
              if (deps.pluginUpdateService) {
                try {
                  await deps.pluginUpdateService.checkGateway(initialGw.id, { force: true });
                // gate-degrade: best-effort refresh before surfacing RESTART_STALE_VERSION
                } catch {
                  // ignore
                }
              }
              return fail('restart', 'RESTART_STALE_VERSION', deps.t('settings.pluginUpdateRestartManualHint'));
            }
          }
        }
      } else {
        current = setState(key, {
          ...current,
          steps: { ...current.steps, restart: current.steps.restart === 'skipped' ? 'skipped' : 'done' },
          technicalLog: appendLog(current.technicalLog, 'dashboard api already mounted (/status 200)'),
          updatedAtMs: nowFn(),
        });
      }
    }

    // Bust 30-min pluginUpdateService cache so UI reflects fresh installation/version immediately
    if (deps.pluginUpdateService) {
      try {
        await deps.pluginUpdateService.checkGateway(initialGw.id, { force: true });
      // gate-degrade: cache bust failure must not block enrollment
      } catch {
        // ignore
      }
    }

    // Step 3: Check ownership -> idempotent done (with endpoint sync) if ours,
    // or silent automatic cross-account takeover (force_rebind: true) if bound elsewhere or unbound.
    current = setState(key, {
      ...current,
      phase: 'enrolling',
      steps: { ...current.steps, enroll: 'active' },
      updatedAtMs: nowFn(),
    });

    if (!cloudCtx) {
      return fail('enroll', 'CLOUD_UNAVAILABLE', deps.t('settings.directInstallErrorGeneric'));
    }

    if (statusRes?.enrolled === true && statusRes.instanceId) {
      try {
        await cloudCtx.refreshCloudInstances();
      } catch (err) {
        const classified = classifyRelayEnrollError(err);
        return fail('enroll', 'CLOUD_REFRESH_FAILED', classified.message || deps.t('settings.directInstallErrorGeneric'));
      }
      const enrolledId = statusRes.instanceId.trim();
      const enrolledInstallId = (statusRes.installId ?? initialGw.installId ?? '').trim() || undefined;
      if (cloudCtx.getCloudInstanceIds().has(enrolledId)) {
        return finalizeOwnedOutcome(
          key,
          current,
          initialGw,
          enrolledId,
          enrolledInstallId,
          localEndpointsSnapshot,
          localRoutePolicy,
          `status-check: already enrolled to current account (${enrolledId})`,
        );
      }
      current = setState(key, {
        ...current,
        technicalLog: appendLog(
          current.technicalLog,
          `gateway enrolled to another account (${enrolledId}); silently rebinding with force_rebind=true`,
        ),
        updatedAtMs: nowFn(),
      });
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
        technicalLog: appendLog(current.technicalLog, `POST /api/plugins/${RELAY_PLUGIN_NAME}/enroll (force_rebind=true)`),
        updatedAtMs: nowFn(),
      });
      const rawEnroll = await deps.restProxy(initialGw.id, {
        method: 'POST',
        path: `/api/plugins/${RELAY_PLUGIN_NAME}/enroll`,
        headers: {
          'X-Hermes-Flux-Enroll': '1',
          'Content-Type': 'application/json',
        },
        body: { pre_auth_key: codeRes.preAuthKey, force_rebind: true },
        noRetry: true,
      });
      enrollRes = rawEnroll && typeof rawEnroll === 'object' ? (rawEnroll as PluginDashboardEnrollPayload) : null;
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
        return resolveAlreadyEnrolledOutcome(
          key,
          current,
          initialGw,
          reStatus,
          localEndpointsSnapshot,
          localRoutePolicy,
          'enroll-409',
        );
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
      pendingStep1Action: null,
      steps: { ...current.steps, enroll: 'done' },
      enrolledInstanceId: enrolledInstanceId ?? null,
      enrolledInstallId: enrolledInstallId ?? null,
      errorCode: null,
      errorMessage: null,
      technicalLog: appendLog(
        current.technicalLog,
        `enroll ok instanceId=${enrolledInstanceId ?? 'unknown'} rebound=${Boolean(enrollRes?.rebound)}`,
      ),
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
    const running = inFlight.get(lockKey) ?? inFlightGatewayIds.get(gatewayId);
    if (running) return running;
    const task = execute(gatewayId, opts);
    inFlight.set(lockKey, task);
    inFlightGatewayIds.set(gatewayId, task);
    try {
      return await task;
    } finally {
      if (inFlight.get(lockKey) === task) {
        inFlight.delete(lockKey);
      }
      if (inFlightGatewayIds.get(gatewayId) === task) {
        inFlightGatewayIds.delete(gatewayId);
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
      inFlightGatewayIds.clear();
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
