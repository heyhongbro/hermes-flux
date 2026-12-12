import { scrubStackTrace, scrubTextTokens } from './scrubber.js';
import type {
  SanitizedStackFrame,
  TelemetryCapabilityFlags,
  TelemetryPlatform,
  TelemetrySentSummary,
} from './types.js';

export interface DiagnosticBundleInput {
  appVersion: string;
  buildId?: string;
  platform: TelemetryPlatform;
  osMajor?: string;
  capabilityFlags?: TelemetryCapabilityFlags;
  recentTelemetry?: readonly TelemetrySentSummary[];
  recentErrors?: readonly {
    ts: number;
    category: string;
    code: string;
    message?: string;
    stack?: string;
  }[];
  notes?: string;
}

export interface SanitizedDiagnosticBundle {
  bundle_schema: 1;
  exported_at_iso: string;
  app_version: string;
  build_id: string;
  platform: TelemetryPlatform;
  os_major: string;
  capability_flags?: TelemetryCapabilityFlags;
  recent_errors: Array<{
    ts: number;
    category: string;
    code: string;
    scrubbed_summary: string;
    stack: SanitizedStackFrame[];
  }>;
  recent_telemetry_reports: readonly TelemetrySentSummary[];
  notes: string;
}

export function buildSanitizedDiagnosticBundle(
  input: DiagnosticBundleInput,
): SanitizedDiagnosticBundle {
  return {
    bundle_schema: 1,
    exported_at_iso: new Date().toISOString(),
    app_version: scrubTextTokens(input.appVersion || 'unknown').slice(0, 32),
    build_id: scrubTextTokens(input.buildId || 'dev').slice(0, 40),
    platform: input.platform,
    os_major: scrubTextTokens(input.osMajor || '').slice(0, 48),
    ...(input.capabilityFlags ? { capability_flags: input.capabilityFlags } : {}),
    recent_errors: (input.recentErrors ?? []).slice(-30).map((e) => ({
      ts: e.ts,
      category: e.category,
      code: e.code,
      scrubbed_summary: scrubTextTokens(e.message || '').slice(0, 160),
      stack: scrubStackTrace(e.stack),
    })),
    recent_telemetry_reports: (input.recentTelemetry ?? []).slice(-20),
    notes: scrubTextTokens(input.notes || '').slice(0, 500),
  };
}
