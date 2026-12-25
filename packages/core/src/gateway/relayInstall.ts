import {
  isPluginConfirmedNotInstalled,
  isPluginStatusDisabled,
  type GatewayPluginUpdateState,
  type PluginScanFindingView,
} from './pluginUpdate.js';
import { isRelaySyntheticUrl } from '../relay/origin.js';
import { normalizeGatewayOriginUrl } from './types.js';

export type GatewayRelayInstallPhase =
  | 'idle'
  | 'ready'
  | 'bind_only'
  | 'installing'
  | 'consent_required'
  | 'scan_caution'
  | 'scan_blocked'
  | 'restarting'
  | 'enrolling'
  | 'conflict_409'
  | 'done'
  | 'failed';

export type GatewayRelayInstallStepStatus = 'pending' | 'active' | 'done' | 'skipped' | 'error';

export type GatewayRelayInstallMode = 'install_and_bind' | 'bind_only';

export interface GatewayRelayInstallConsent {
  readonly sha: string;
  readonly hash?: string;
  readonly deltaLines: readonly string[];
  readonly delta?: Readonly<Record<string, readonly string[]>>;
}

export interface GatewayRelayInstallState {
  readonly targetKey: string;
  readonly gatewayId: string;
  readonly phase: GatewayRelayInstallPhase;
  readonly mode: GatewayRelayInstallMode;
  readonly steps: {
    readonly install: GatewayRelayInstallStepStatus;
    readonly restart: GatewayRelayInstallStepStatus;
    readonly enroll: GatewayRelayInstallStepStatus;
  };
  readonly inspectedSha?: string | null;
  readonly inspectedCapabilityHash?: string | null;
  readonly pendingStep1Action?: 'install' | 'update' | null;
  readonly consent?: GatewayRelayInstallConsent;
  readonly scanVerdict?: string | null;
  readonly scanFindings?: readonly PluginScanFindingView[];
  readonly enrolledInstanceId?: string | null;
  readonly enrolledInstallId?: string | null;
  readonly conflictInstanceId?: string | null;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly technicalLog?: readonly string[];
  readonly updatedAtMs: number;
}

export function buildRelayInstallTargetKey(input: {
  installId?: string | null;
  url?: string | null;
  id: string;
}): string {
  const installId = (input.installId ?? '').trim();
  if (installId) return `install:${installId}`;
  const rawUrl = (input.url ?? '').trim();
  if (rawUrl && !isRelaySyntheticUrl(rawUrl)) {
    const norm = normalizeGatewayOriginUrl(rawUrl);
    if (norm) return `url:${norm}`;
  }
  return `gw:${input.id}`;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true;
  if (
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.ts.net') ||
    host.endsWith('.lan')
  ) {
    return true;
  }
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 127 || a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

/**
 * Returns true when a gateway URL uses unencrypted HTTP over a public (non-loopback,
 * non-RFC1918, non-Tailscale CGNAT, non-local DNS) address.
 */
export function isPublicCleartextGatewayUrl(rawUrl: string | null | undefined): boolean {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed || isRelaySyntheticUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:') return false;
    return !isPrivateOrLocalHostname(parsed.hostname);
  // gate-degrade: invalid URL is treated as not cleartext public here and rejected downstream
  } catch {
    return false;
  }
}

export interface DirectRelayInstallEligibility {
  readonly eligible: boolean;
  readonly mode: GatewayRelayInstallMode;
  readonly reason?: 'offline' | 'already_relay' | 'legacy_gateway' | 'cleartext_public';
}

export function isDirectRelayInstallEligible(input: {
  status?: string;
  activeRouteKind?: string;
  routeKind?: string;
  hasRelay?: boolean;
  url?: string;
  activeEndpointUrl?: string;
  pluginUpdate?: GatewayPluginUpdateState | null;
}): DirectRelayInstallEligibility {
  const pluginConfirmedNotInstalled = isPluginConfirmedNotInstalled(input.pluginUpdate);
  if (input.hasRelay && !pluginConfirmedNotInstalled) {
    return { eligible: false, mode: 'install_and_bind', reason: 'already_relay' };
  }
  if (input.status !== 'connected' || input.activeRouteKind === 'relay') {
    return { eligible: false, mode: 'install_and_bind', reason: 'offline' };
  }
  if (input.pluginUpdate?.nativeManageSupported === false) {
    return { eligible: false, mode: 'install_and_bind', reason: 'legacy_gateway' };
  }
  if (isPublicCleartextGatewayUrl(input.activeEndpointUrl || input.url)) {
    return { eligible: false, mode: 'install_and_bind', reason: 'cleartext_public' };
  }
  const mode: GatewayRelayInstallMode =
    input.pluginUpdate?.installed === true &&
    !isPluginStatusDisabled(input.pluginUpdate.pluginStatus) &&
    input.pluginUpdate.updateAvailable !== true
      ? 'bind_only'
      : 'install_and_bind';
  return { eligible: true, mode };
}

export type GatewayRelayUnavailableReason =
  | 'not_signed_in'
  | 'not_signed_in_only'
  | 'relay_paused'
  | 'offline'
  | 'not_bound'
  | 'no_plugin'
  | 'manual_fallback';

export interface GatewayRelayAccessInput {
  readonly cloudSignedIn: boolean;
  readonly hasRelay: boolean;
  readonly relayEnabled?: boolean;
  readonly status?: string;
  readonly activeRouteKind?: string;
  readonly routeKind?: string;
  readonly url?: string;
  readonly activeEndpointUrl?: string;
  readonly pluginUpdate?: GatewayPluginUpdateState | null;
  readonly hasDirectInstallAction?: boolean;
}

export interface GatewayRelayAccessDecision {
  readonly pluginInstalled: boolean;
  readonly pluginConfirmedNotInstalled: boolean;
  readonly pluginChecking: boolean;
  readonly pluginCheckFailed: boolean;
  readonly canSelectRelay: boolean;
  readonly needsPluginInstallOrBind: boolean;
  readonly directInstallEligibility: DirectRelayInstallEligibility;
  readonly canDirectInstall: boolean;
  readonly unavailableReason: GatewayRelayUnavailableReason | null;
}

/**
 * Single source of truth for Cloud Relay route gating and install/login CTA decisions
 * across Desktop and Mobile UI.
 */
export function evaluateGatewayRelayAccess(
  input: GatewayRelayAccessInput,
): GatewayRelayAccessDecision {
  const pluginInstalled = Boolean(input.pluginUpdate?.installed);
  const pluginConfirmedNotInstalled = isPluginConfirmedNotInstalled(input.pluginUpdate);
  const pluginChecking = !pluginInstalled && input.pluginUpdate?.phase === 'checking';
  const pluginCheckFailed = !pluginInstalled && input.pluginUpdate?.phase === 'failed';
  const isRelayPaused = Boolean(input.hasRelay && input.relayEnabled === false);
  const directInstallEligibility = isDirectRelayInstallEligible({
    status: input.status,
    activeRouteKind: input.activeRouteKind,
    routeKind: input.routeKind,
    hasRelay: input.hasRelay,
    url: input.url,
    activeEndpointUrl: input.activeEndpointUrl,
    pluginUpdate: input.pluginUpdate,
  });
  const canDirectInstall = Boolean(
    input.cloudSignedIn &&
      directInstallEligibility.eligible &&
      input.hasDirectInstallAction !== false,
  );
  const canSelectRelay = Boolean(
    input.hasRelay && input.cloudSignedIn && !pluginConfirmedNotInstalled && !isRelayPaused,
  );
  const needsPluginInstallOrBind = !input.hasRelay || pluginConfirmedNotInstalled;

  let unavailableReason: GatewayRelayUnavailableReason | null = null;
  if (!canSelectRelay) {
    if (!input.cloudSignedIn) {
      unavailableReason = pluginInstalled ? 'not_signed_in_only' : 'not_signed_in';
    } else if (!pluginConfirmedNotInstalled && isRelayPaused) {
      unavailableReason = 'relay_paused';
    } else if (input.status !== 'connected') {
      unavailableReason = 'offline';
    } else if (pluginInstalled) {
      unavailableReason = 'not_bound';
    } else if (directInstallEligibility.eligible) {
      unavailableReason = 'no_plugin';
    } else if (directInstallEligibility.reason === 'offline') {
      unavailableReason = 'offline';
    } else {
      unavailableReason = 'manual_fallback';
    }
  }

  return {
    pluginInstalled,
    pluginConfirmedNotInstalled,
    pluginChecking,
    pluginCheckFailed,
    canSelectRelay,
    needsPluginInstallOrBind,
    directInstallEligibility,
    canDirectInstall,
    unavailableReason,
  };
}

export type RelayEnrollErrorKind =
  | 'conflict_409'
  | 'passwordless_remote'
  | 'legacy_gateway'
  | 'auth_401'
  | 'not_found_404'
  | 'generic';

export function classifyRelayEnrollError(err: unknown): {
  readonly kind: RelayEnrollErrorKind;
  readonly message: string;
} {
  let message = '';
  let code = '';
  if (err instanceof Error) {
    message = err.message;
  } else if (err && typeof err === 'object') {
    const rec = err as { message?: unknown; error?: unknown; detail?: unknown; code?: unknown };
    if (typeof rec.message === 'string' && rec.message.trim()) message = rec.message.trim();
    else if (typeof rec.detail === 'string' && rec.detail.trim()) message = rec.detail.trim();
    else if (typeof rec.error === 'string' && rec.error.trim()) message = rec.error.trim();
    if (typeof rec.code === 'number' || typeof rec.code === 'string') code = String(rec.code);
  } else if (err != null) {
    message = String(err);
  }
  const blob = `${code} ${message}`;
  if (/HTTP 409\b|ALREADY_ENROLLED/i.test(blob)) {
    return { kind: 'conflict_409', message: message || 'ALREADY_ENROLLED' };
  }
  if (/PASSWORDLESS_REMOTE_FORBIDDEN/i.test(blob)) {
    return { kind: 'passwordless_remote', message: message || 'PASSWORDLESS_REMOTE_FORBIDDEN' };
  }
  if (/-32601|Method not found|Unknown method/i.test(blob)) {
    return { kind: 'legacy_gateway', message: message || 'Method not found' };
  }
  if (/HTTP 401\b|Unauthorized/i.test(blob)) {
    return { kind: 'auth_401', message: message || 'Unauthorized' };
  }
  if (/HTTP 404\b|Not Found/i.test(blob)) {
    return { kind: 'not_found_404', message: message || 'Not Found' };
  }
  return { kind: 'generic', message: message || 'Unknown error' };
}
