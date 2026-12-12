export const TELEMETRY_CONSENT_SCHEMA_VERSION = 1;

export type TelemetryConsentChoice = 'unset' | 'accepted' | 'declined';

export interface TelemetryConsentState {
  anonInstallId: string;
  consent: TelemetryConsentChoice;
  consentSchemaVersion: number;
  updatedAtMs: number;
}

export interface TelemetryCapabilityFlags {
  jsHeap: boolean;
  longTask: boolean;
  processRss: boolean;
  nativeCrashMarker: boolean;
  granularSocketErrors: boolean;
}

export type TelemetryPlatform =
  | 'desktop_win'
  | 'desktop_mac'
  | 'desktop_linux'
  | 'ios'
  | 'android'
  | 'web'
  | 'gateway_host';

export type TelemetryArch = 'x86_64' | 'arm64' | 'ia32' | 'arm' | 'wasm' | 'unknown';

export type TelemetryPerfMetricName =
  | 'cold_start_ms'
  | 'first_render_ms'
  | 'cache_hydrate_ms'
  | 'long_task_count'
  | 'long_task_max_ms'
  | 'js_heap_mb'
  | 'process_rss_mb'
  | 'stream_chunk_gap_p95_ms';

export type TelemetryErrorCategory =
  | 'js_uncaught'
  | 'unhandled_rejection'
  | 'react_error_boundary'
  | 'electron_main_crash'
  | 'renderer_gone'
  | 'capacitor_bridge_error'
  | 'updater_error'
  | 'dns_resolve_fail'
  | 'tls_handshake_fail'
  | 'ws_connect_timeout'
  | 'ws_connect_failed_opaque'
  | 'ws_close_abnormal'
  | 'rpc_protocol_mismatch'
  | 'gateway_version_unsupported';

export interface SanitizedStackFrame {
  file: string;
  line: number;
  col: number;
  fn?: string;
}

/**
 * Strictly enumerated error item — intentionally omits `message` free-text.
 */
export interface TelemetryErrorItem {
  category: TelemetryErrorCategory;
  code: string;
  fingerprint: string;
  count: number;
  stack: SanitizedStackFrame[];
}

export interface TelemetryPerfItem {
  metric: TelemetryPerfMetricName;
  sum_ms: number;
  count: number;
  buckets: number[];
}

export interface TelemetryStartupMetrics {
  cold_start_ms?: number | null;
  first_render_ms?: number | null;
  cache_hydrate_ms?: number | null;
}

export interface TelemetryIngestPayload {
  schema_version: 1;
  anon_id: string;
  entity_type: 'client' | 'plugin';
  platform: TelemetryPlatform;
  arch: TelemetryArch;
  os_major: string;
  app_version: string;
  gateway_version?: string;
  build_id?: string;
  capability_flags?: TelemetryCapabilityFlags;
  startup?: {
    cold_start_ms?: number;
    first_render_ms?: number;
    cache_hydrate_ms?: number;
  };
  perf?: TelemetryPerfItem[];
  errors?: TelemetryErrorItem[];
}

export interface TelemetryQueuedBatch {
  queuedAtMs: number;
  kind?: 'startup' | 'periodic' | 'error';
  payload: TelemetryIngestPayload;
}

export interface TelemetrySentSummary {
  sentAtMs: number;
  kind: 'startup' | 'periodic' | 'error';
  payload: TelemetryIngestPayload;
}

export interface TelemetryStateAdapter {
  loadState(): Promise<TelemetryConsentState | null>;
  saveState(state: TelemetryConsentState): Promise<void>;
  loadPendingQueue(): Promise<TelemetryQueuedBatch[]>;
  savePendingQueue(items: TelemetryQueuedBatch[]): Promise<void>;
  consumeCrashMarker?(): Promise<{ category: TelemetryErrorCategory; code: string; stack: SanitizedStackFrame[] } | null>;
}

export function buildTelemetrySamplePayload(opts?: {
  appVersion?: string;
  platform?: TelemetryPlatform;
  buildId?: string;
}): TelemetryIngestPayload {
  return {
    schema_version: 1,
    anon_id: '00000000-0000-4000-8000-000000000000',
    entity_type: 'client',
    platform: opts?.platform ?? 'desktop_mac',
    arch: 'arm64',
    os_major: 'macOS 15',
    app_version: opts?.appVersion || '1.0.0',
    build_id: opts?.buildId || 'a1b2c3d',
    startup: {
      cold_start_ms: 420,
      first_render_ms: 165,
      cache_hydrate_ms: 38,
    },
    errors: [
      {
        category: 'ws_connect_failed_opaque',
        code: 'WS_1006',
        fingerprint: '8f14e45fceea167a5a36dedd4bea2543a1b2c3d4e5f60718293a4b5c6d7e8f90',
        count: 1,
        stack: [{ file: 'relay/tunnelManager.js', line: 142, col: 18, fn: 'connect' }],
      },
    ],
  };
}
