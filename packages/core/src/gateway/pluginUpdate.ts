import type { AgentPluginRow, PluginCheckRow, PluginScanFinding } from '../rpc/contracts/gateway-contract.generated.js';
import { compareSemver } from '../update/updateManifest.js';

export const RELAY_PLUGIN_NAME = 'hermes-flux-relay';
export const RELAY_PLUGIN_REPO_URL = 'https://github.com/heyhongbro/hermes-flux-relay-plugin';
export const RELAY_PLUGIN_LATEST_JSON_URL = 'https://www.hermesflux.com/releases/relay/latest/latest.json';
export const PLUGIN_UPDATE_CHECK_TTL_MS = 30 * 60 * 1000;
export const PLUGIN_CHECK_TIMEOUT_MS = 12_000;
export const PLUGIN_MANAGE_TIMEOUT_MS = 120_000;

export type PluginUpdateProvenanceClass =
  | 'git'
  | 'catalog'
  | 'manual'
  | 'self_cloned'
  | 'pinned'
  | 'legacy'
  | 'unknown';

export type PluginUpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'up_to_date'
  | 'updating'
  | 'consent_required'
  | 'scan_caution'
  | 'scan_blocked'
  | 'reconnecting'
  | 'restarting'
  | 'restart_manual_required'
  | 'manual_required'
  | 'updated'
  | 'failed';

export interface PluginConsentDetails {
  readonly sha?: string;
  readonly deltaLines: readonly string[];
  readonly delta?: Readonly<Record<string, readonly string[]>>;
}

export interface PluginScanFindingView {
  readonly code?: string;
  readonly severity?: string;
  readonly category?: string;
  readonly message: string;
  readonly path?: string;
  readonly line?: number;
}

export interface GatewayPluginUpdateState {
  readonly gatewayId: string;
  readonly installed: boolean;
  readonly checkedAtMs: number;
  readonly phase: PluginUpdatePhase;
  readonly currentVersion: string | null;
  readonly currentSha: string | null;
  readonly latestVersion: string | null;
  readonly latestSha: string | null;
  readonly updateTarget: string | null;
  readonly updateAvailable: boolean;
  readonly autoUpdateSupported: boolean;
  readonly nativeManageSupported?: boolean;
  readonly pluginStatus?: string | null;
  readonly provenanceClass: PluginUpdateProvenanceClass;
  readonly needsFixing?: string | null;
  readonly minHermes?: string | null;
  readonly reason?: string | null;
  readonly manualCommand: string | null;
  readonly consent?: PluginConsentDetails;
  readonly scanVerdict?: string | null;
  readonly scanFindings?: readonly PluginScanFindingView[];
  readonly errorMessage?: string | null;
}

export interface GatewayPluginUpdateSummaryItem {
  readonly gatewayId: string;
  readonly gatewayName: string;
  readonly isRelay: boolean;
  readonly state: GatewayPluginUpdateState;
}

export interface GatewayPluginUpdateSummary {
  readonly totalCount: number;
  readonly updateAvailableCount: number;
  readonly updatingCount: number;
  readonly restartManualCount: number;
  readonly hasUpdates: boolean;
  readonly primaryGatewayId: string | null;
  readonly items: readonly GatewayPluginUpdateSummaryItem[];
}

export interface PluginLatestManifestInfo {
  readonly version?: string | null;
  readonly tag?: string | null;
}

const FULL_SHA_RE = /^[0-9a-f]{40}$/i;
const SHORT_SHA_RE = /^[0-9a-f]{7,12}$/i;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function isCommitSha(value: string | null | undefined): boolean {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return false;
  return FULL_SHA_RE.test(trimmed) || SHORT_SHA_RE.test(trimmed);
}

export function formatPluginVersionOrRef(
  value: string | null | undefined,
  fallback = '—',
): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) return fallback;
  if (FULL_SHA_RE.test(trimmed)) return trimmed.slice(0, 7);
  if (SHORT_SHA_RE.test(trimmed)) return trimmed;
  if (SEMVER_RE.test(trimmed)) {
    return trimmed.startsWith('v') || trimmed.startsWith('V')
      ? `v${trimmed.slice(1)}`
      : `v${trimmed}`;
  }
  return trimmed;
}

export function isPluginStatusDisabled(status?: string | null): boolean {
  const norm = (status ?? '').trim().toLowerCase();
  if (!norm) return false;
  if (norm === 'enabled' || norm === 'active' || norm === 'loaded' || norm === 'running') {
    return false;
  }
  return (
    norm === 'disabled' ||
    norm === 'not enabled' ||
    norm === 'not_enabled' ||
    norm === 'not-enabled' ||
    norm === 'inactive' ||
    norm === 'off' ||
    norm === 'unloaded' ||
    norm === 'installed' ||
    norm === 'available' ||
    /^not[\s_-]+enabled\b/.test(norm)
  );
}

export function normalizePluginProvenanceClass(
  rawClass?: string | null,
  legacyDetected?: boolean,
): PluginUpdateProvenanceClass {
  if (legacyDetected) return 'legacy';
  const norm = (rawClass ?? '').trim().toLowerCase();
  if (
    norm === 'git' ||
    norm === 'catalog' ||
    norm === 'manual' ||
    norm === 'self_cloned' ||
    norm === 'pinned'
  ) {
    return norm;
  }
  return 'unknown';
}

export function resolveManualPluginUpdateCommand(input: {
  provenanceClass: PluginUpdateProvenanceClass;
  reason?: string | null;
  pinnedSha?: string | null;
  restartOnly?: boolean;
}): string {
  if (input.restartOnly) {
    return 'hermes gateway restart';
  }
  switch (input.provenanceClass) {
    case 'git':
    case 'catalog':
      return `hermes plugins update ${RELAY_PLUGIN_NAME} && hermes gateway restart`;
    case 'manual':
    case 'legacy':
      return `hermes plugins install ${RELAY_PLUGIN_REPO_URL} --force && hermes gateway restart`;
    case 'self_cloned': {
      const reasonLower = (input.reason ?? '').toLowerCase();
      if (reasonLower.includes('linked to')) {
        return 'git pull && hermes gateway restart';
      }
      return `hermes plugins adopt ${RELAY_PLUGIN_NAME} && hermes plugins update ${RELAY_PLUGIN_NAME} && hermes gateway restart`;
    }
    case 'pinned': {
      const ref = (input.pinnedSha ?? '').trim();
      return ref
        ? `hermes plugins update ${RELAY_PLUGIN_NAME} --ref ${ref} && hermes gateway restart`
        : `hermes plugins update ${RELAY_PLUGIN_NAME} && hermes gateway restart`;
    }
    default:
      return `hermes plugins install ${RELAY_PLUGIN_REPO_URL} --force && hermes gateway restart`;
  }
}

export function normalizeScanFindings(
  findings?: readonly (Partial<PluginScanFinding> & { message?: string; code?: string; path?: string })[] | null,
): PluginScanFindingView[] {
  if (!findings || findings.length === 0) return [];
  return findings.map((item) => {
    const code = item.pattern_id ?? item.code;
    const message = item.description ?? item.message ?? code ?? 'Scan finding';
    const filePath = item.file ?? item.path;
    return {
      ...(code ? { code } : {}),
      ...(item.severity ? { severity: item.severity } : {}),
      ...(item.category ? { category: item.category } : {}),
      message,
      ...(filePath ? { path: filePath } : {}),
      ...(typeof item.line === 'number' ? { line: item.line } : {}),
    };
  });
}

export function createNotInstalledPluginUpdateState(
  gatewayId: string,
  checkedAtMs = Date.now(),
  opts?: { nativeManageSupported?: boolean },
): GatewayPluginUpdateState {
  return {
    gatewayId,
    installed: false,
    checkedAtMs,
    phase: 'up_to_date',
    currentVersion: null,
    currentSha: null,
    latestVersion: null,
    latestSha: null,
    updateTarget: null,
    updateAvailable: false,
    autoUpdateSupported: false,
    ...(opts?.nativeManageSupported !== undefined ? { nativeManageSupported: opts.nativeManageSupported } : {}),
    pluginStatus: null,
    provenanceClass: 'unknown',
    manualCommand: null,
  };
}

export function createCheckingPluginUpdateState(
  gatewayId: string,
  checkedAtMs = 0,
): GatewayPluginUpdateState {
  return {
    gatewayId,
    installed: false,
    checkedAtMs,
    phase: 'checking',
    currentVersion: null,
    currentSha: null,
    latestVersion: null,
    latestSha: null,
    updateTarget: null,
    updateAvailable: false,
    autoUpdateSupported: false,
    pluginStatus: null,
    provenanceClass: 'unknown',
    manualCommand: null,
    errorMessage: null,
  };
}

export function createCheckFailedPluginUpdateState(
  gatewayId: string,
  checkedAtMs = 0,
  errorMessage?: string | null,
): GatewayPluginUpdateState {
  return {
    gatewayId,
    installed: false,
    checkedAtMs,
    phase: 'failed',
    currentVersion: null,
    currentSha: null,
    latestVersion: null,
    latestSha: null,
    updateTarget: null,
    updateAvailable: false,
    autoUpdateSupported: false,
    pluginStatus: null,
    provenanceClass: 'unknown',
    manualCommand: null,
    errorMessage: errorMessage ?? null,
  };
}

export function isPluginConfirmedNotInstalled(
  state?: GatewayPluginUpdateState | null,
): boolean {
  return Boolean(
    state &&
      state.installed === false &&
      state.phase !== 'checking' &&
      state.phase !== 'failed',
  );
}

export function evaluatePluginUpdateFromGatewayData(input: {
  gatewayId: string;
  row?: Partial<AgentPluginRow> | null;
  checkRow?: Partial<PluginCheckRow> | null;
  legacyDetected?: boolean;
  latestManifest?: PluginLatestManifestInfo | null;
  nowMs?: number;
}): GatewayPluginUpdateState {
  const checkedAtMs = input.nowMs ?? Date.now();
  const { row, checkRow } = input;
  if (!row && !checkRow) {
    return createNotInstalledPluginUpdateState(input.gatewayId, checkedAtMs);
  }

  const provenanceClass = normalizePluginProvenanceClass(
    checkRow?.class ?? row?.source,
    input.legacyDetected,
  );
  const currentVersion = (row?.version ?? (isCommitSha(checkRow?.current) ? null : checkRow?.current) ?? null) || null;
  const currentSha =
    (row?.installed_sha ?? (isCommitSha(checkRow?.current) ? checkRow?.current : null) ?? null) || null;

  let latestVersion: string | null = row?.catalog_version ?? null;
  let latestSha: string | null = row?.catalog_sha ?? null;
  const rawLatest = (checkRow?.latest ?? row?.update_target ?? '').trim();
  if (rawLatest) {
    if (isCommitSha(rawLatest)) {
      latestSha = rawLatest;
    } else if (!latestVersion || (!isCommitSha(latestVersion) && compareSemver(rawLatest, latestVersion) > 0)) {
      latestVersion = rawLatest;
    }
  }

  const manifestVersion = (input.latestManifest?.version ?? '').trim() || null;
  let updateAvailable = Boolean(checkRow?.update_available ?? row?.update_available);
  if (
    manifestVersion &&
    currentVersion &&
    provenanceClass !== 'pinned' &&
    provenanceClass !== 'catalog' &&
    compareSemver(manifestVersion, currentVersion) > 0
  ) {
    updateAvailable = true;
    if (!latestVersion || (!isCommitSha(latestVersion) && compareSemver(manifestVersion, latestVersion) > 0)) {
      latestVersion = manifestVersion;
    }
  } else if (!latestVersion && manifestVersion && updateAvailable && isCommitSha(latestSha) === false) {
    latestVersion = manifestVersion;
  }

  const preferManifestTarget =
    Boolean(manifestVersion) &&
    latestVersion === manifestVersion &&
    provenanceClass !== 'catalog' &&
    provenanceClass !== 'pinned' &&
    (!rawLatest ||
      (!isCommitSha(rawLatest) && compareSemver(manifestVersion!, rawLatest) > 0) ||
      checkRow?.update_available !== true);
  const updateTarget = preferManifestTarget
    ? manifestVersion
    : (rawLatest || latestVersion || latestSha || row?.update_target || '').trim() || null;
  const needsFixing = checkRow?.needs_fixing ?? null;
  const minHermes = checkRow?.min_hermes ?? null;
  const reason = checkRow?.reason ?? null;

  const canAutoByProvenance = provenanceClass === 'git' || provenanceClass === 'catalog';
  const blockedByHost = Boolean(minHermes) || Boolean(needsFixing);
  const autoUpdateSupported = canAutoByProvenance && !blockedByHost;

  let phase: PluginUpdatePhase = 'up_to_date';
  if (updateAvailable || blockedByHost) {
    phase = autoUpdateSupported ? 'available' : 'manual_required';
  }

  return {
    gatewayId: input.gatewayId,
    installed: true,
    checkedAtMs,
    phase,
    currentVersion,
    currentSha,
    latestVersion,
    latestSha,
    updateTarget,
    updateAvailable,
    autoUpdateSupported,
    nativeManageSupported: !input.legacyDetected,
    pluginStatus: typeof row?.status === 'string' && row.status.trim() ? row.status.trim().toLowerCase() : null,
    provenanceClass,
    ...(needsFixing ? { needsFixing } : {}),
    ...(minHermes ? { minHermes } : {}),
    ...(reason ? { reason } : {}),
    manualCommand: resolveManualPluginUpdateCommand({
      provenanceClass,
      reason,
      pinnedSha: row?.pinned_sha ?? currentSha,
    }),
  };
}

export function summarizeGatewayPluginUpdates(
  statesByGatewayId:
    | ReadonlyMap<string, GatewayPluginUpdateState>
    | Readonly<Record<string, GatewayPluginUpdateState>>,
  gateways: readonly {
    readonly id: string;
    readonly name: string;
    readonly enabled?: boolean;
    readonly hasRelay?: boolean;
    readonly routeKind?: string;
  }[],
): GatewayPluginUpdateSummary {
  const getState = (id: string): GatewayPluginUpdateState | undefined =>
    statesByGatewayId instanceof Map
      ? statesByGatewayId.get(id)
      : (statesByGatewayId as Readonly<Record<string, GatewayPluginUpdateState>>)[id];

  const items: GatewayPluginUpdateSummaryItem[] = [];
  let updateAvailableCount = 0;
  let updatingCount = 0;
  let restartManualCount = 0;
  let primaryGatewayId: string | null = null;

  for (const gw of gateways) {
    if (gw.enabled === false) continue;
    const state = getState(gw.id);
    if (!state || !state.installed) continue;
    const isRelay = Boolean(gw.hasRelay || gw.routeKind === 'relay');
    items.push({
      gatewayId: gw.id,
      gatewayName: gw.name,
      isRelay,
      state,
    });
    const isInFlight =
      state.phase === 'updating' || state.phase === 'reconnecting' || state.phase === 'restarting';
    if (isInFlight) {
      updatingCount += 1;
    }
    if (state.phase === 'restart_manual_required') {
      restartManualCount += 1;
    }
    const needsAttention =
      state.updateAvailable ||
      state.phase === 'available' ||
      state.phase === 'consent_required' ||
      state.phase === 'scan_caution' ||
      state.phase === 'scan_blocked' ||
      state.phase === 'restart_manual_required' ||
      state.phase === 'manual_required';
    if (needsAttention) {
      updateAvailableCount += 1;
      if (!primaryGatewayId) primaryGatewayId = gw.id;
    }
  }

  return {
    totalCount: items.length,
    updateAvailableCount,
    updatingCount,
    restartManualCount,
    hasUpdates: updateAvailableCount > 0,
    primaryGatewayId,
    items,
  };
}

export async function fetchLatestPluginManifest(
  fetchImpl?: typeof globalThis.fetch,
): Promise<PluginLatestManifestInfo | null> {
  const fetcher = fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  if (!fetcher) return null;
  try {
    const res = await fetcher(RELAY_PLUGIN_LATEST_JSON_URL, {
      method: 'GET',
      cache: 'no-store',
      signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(4000) : undefined,
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as { version?: unknown; tag?: unknown };
    return {
      version: typeof raw?.version === 'string' ? raw.version : null,
      tag: typeof raw?.tag === 'string' ? raw.tag : null,
    };
  // gate-degrade: 离线或官网不可达时忽略只读 latest.json 兜底，不影响原生 RPC 链路
  } catch {
    return null;
  }
}

