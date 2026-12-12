import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  classifyPrePopSocketError,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  TELEMETRY_CONSENT_SCHEMA_VERSION,
  type SanitizedStackFrame,
  type TelemetryConsentChoice,
  type TelemetryConsentState,
  type TelemetryErrorCategory,
  type TelemetryQueuedBatch,
} from '@hermes-flux/core';

export const TELEMETRY_MAX_PAYLOAD_BYTES = 16 * 1024;
const ALLOWED_CONTROL_PLANE_ORIGIN = new URL(DEFAULT_RELAY_CONTROL_PLANE_URL).origin;

export interface DesktopTelemetryCrashMarker {
  category: TelemetryErrorCategory;
  code: string;
  stack: SanitizedStackFrame[];
  recordedAtMs: number;
}

export interface DesktopTelemetryDiskFile {
  anonInstallId: string;
  consent: TelemetryConsentChoice;
  consentSchemaVersion: number;
  updatedAtMs: number;
  pendingQueue: TelemetryQueuedBatch[];
  pendingCrashMarker: DesktopTelemetryCrashMarker | null;
}

export interface DesktopTelemetryStore {
  getState(): TelemetryConsentState;
  setConsent(choice: Exclude<TelemetryConsentChoice, 'unset'>): TelemetryConsentState;
  resetAnonId(): TelemetryConsentState;
  loadPendingQueue(): TelemetryQueuedBatch[];
  savePendingQueue(items: TelemetryQueuedBatch[]): void;
  writeCrashMarker(marker: DesktopTelemetryCrashMarker): boolean;
  consumeCrashMarker(): DesktopTelemetryCrashMarker | null;
}

function defaultDiskFile(): DesktopTelemetryDiskFile {
  return {
    anonInstallId: crypto.randomUUID(),
    consent: 'unset',
    consentSchemaVersion: TELEMETRY_CONSENT_SCHEMA_VERSION,
    updatedAtMs: Date.now(),
    pendingQueue: [],
    pendingCrashMarker: null,
  };
}

export function createDesktopTelemetryStore(userDataDir: string): DesktopTelemetryStore {
  const filePath = path.join(userDataDir, 'telemetry.json');

  const readDisk = (): DesktopTelemetryDiskFile => {
    try {
      if (!fs.existsSync(filePath)) {
        const fresh = defaultDiskFile();
        writeDisk(fresh);
        return fresh;
      }
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<DesktopTelemetryDiskFile>;
      return {
        anonInstallId: typeof parsed.anonInstallId === 'string' && parsed.anonInstallId ? parsed.anonInstallId : crypto.randomUUID(),
        consent: parsed.consent === 'accepted' || parsed.consent === 'declined' ? parsed.consent : 'unset',
        consentSchemaVersion: Number.isInteger(parsed.consentSchemaVersion)
          ? Number(parsed.consentSchemaVersion)
          : 0,
        updatedAtMs: Number(parsed.updatedAtMs || Date.now()),
        pendingQueue: Array.isArray(parsed.pendingQueue) ? parsed.pendingQueue.slice(-5) : [],
        pendingCrashMarker: parsed.pendingCrashMarker ?? null,
      };
    // gate-degrade: corrupted or missing telemetry disk state resets to fresh anonymous UUID
    } catch {
      const fresh = defaultDiskFile();
      writeDisk(fresh);
      return fresh;
    }
  };

  const writeDisk = (data: DesktopTelemetryDiskFile): boolean => {
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, filePath);
      return true;
    // gate-degrade: disk write failure degrades gracefully without crashing desktop main process
    } catch {
      return false;
    }
  };

  const isConsentActive = (d: DesktopTelemetryDiskFile): boolean =>
    d.consent === 'accepted' &&
    Number.isInteger(d.consentSchemaVersion) &&
    d.consentSchemaVersion >= TELEMETRY_CONSENT_SCHEMA_VERSION;

  return {
    getState(): TelemetryConsentState {
      const d = readDisk();
      return {
        anonInstallId: d.anonInstallId,
        consent: d.consent,
        consentSchemaVersion: d.consentSchemaVersion,
        updatedAtMs: d.updatedAtMs,
      };
    },
    setConsent(choice: Exclude<TelemetryConsentChoice, 'unset'>): TelemetryConsentState {
      const d = readDisk();
      d.consent = choice;
      d.consentSchemaVersion = TELEMETRY_CONSENT_SCHEMA_VERSION;
      d.updatedAtMs = Date.now();
      if (choice === 'declined') {
        d.pendingQueue = [];
        d.pendingCrashMarker = null;
      }
      writeDisk(d);
      return {
        anonInstallId: d.anonInstallId,
        consent: d.consent,
        consentSchemaVersion: d.consentSchemaVersion,
        updatedAtMs: d.updatedAtMs,
      };
    },
    resetAnonId(): TelemetryConsentState {
      const d = readDisk();
      d.anonInstallId = crypto.randomUUID();
      d.updatedAtMs = Date.now();
      writeDisk(d);
      return {
        anonInstallId: d.anonInstallId,
        consent: d.consent,
        consentSchemaVersion: d.consentSchemaVersion,
        updatedAtMs: d.updatedAtMs,
      };
    },
    loadPendingQueue(): TelemetryQueuedBatch[] {
      const d = readDisk();
      return isConsentActive(d) ? d.pendingQueue : [];
    },
    savePendingQueue(items: TelemetryQueuedBatch[]): void {
      const d = readDisk();
      d.pendingQueue = isConsentActive(d) ? items.slice(-5) : [];
      writeDisk(d);
    },
    writeCrashMarker(marker: DesktopTelemetryCrashMarker): boolean {
      const d = readDisk();
      if (!isConsentActive(d)) return false;
      const candidate: DesktopTelemetryCrashMarker = {
        ...marker,
        stack: Array.isArray(marker.stack) ? [...marker.stack] : [],
      };
      while (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > 2048 && candidate.stack.length > 0) {
        candidate.stack.pop();
      }
      if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > 2048) return false;
      d.pendingCrashMarker = candidate;
      return writeDisk(d);
    },
    consumeCrashMarker(): DesktopTelemetryCrashMarker | null {
      const d = readDisk();
      const marker = d.pendingCrashMarker;
      if (!marker) return null;
      d.pendingCrashMarker = null;
      writeDisk(d);
      return marker;
    },
  };
}

export async function sendDesktopTelemetryPayload(opts: {
  store: DesktopTelemetryStore;
  endpointUrl: string;
  payload: unknown;
  isPackaged: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number; errorCategory?: string }> {
  const st = opts.store.getState();
  if (
    st.consent !== 'accepted' ||
    !Number.isInteger(st.consentSchemaVersion) ||
    st.consentSchemaVersion < TELEMETRY_CONSENT_SCHEMA_VERSION
  ) {
    return { ok: false, status: 403 };
  }

  let parsed: URL;
  try {
    parsed = new URL(String(opts.endpointUrl || ''));
  // gate-degrade: invalid URL rejected cleanly with status 400
  } catch {
    return { ok: false, status: 400 };
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, status: 400 };
  }
  if (parsed.pathname !== '/v1/telemetry/ingest') {
    return { ok: false, status: 400 };
  }

  const isAllowedProduction = parsed.protocol === 'https:' && parsed.origin === ALLOWED_CONTROL_PLANE_ORIGIN;
  const isAllowedLoopback =
    !opts.isPackaged &&
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
    Boolean(parsed.port);
  if (!isAllowedProduction && !isAllowedLoopback) {
    return { ok: false, status: 400 };
  }

  if (typeof opts.payload !== 'object' || opts.payload === null || Array.isArray(opts.payload)) {
    return { ok: false, status: 400 };
  }
  const body = JSON.stringify(opts.payload);
  if (Buffer.byteLength(body, 'utf8') > TELEMETRY_MAX_PAYLOAD_BYTES) {
    return { ok: false, status: 413 };
  }

  try {
    const fetchFn = opts.fetchImpl ?? fetch;
    const res = await fetchFn(parsed.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(8_000),
    });
    return { ok: res.ok || res.status === 202, status: res.status };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      errorCategory: classifyPrePopSocketError(err, true),
    };
  }
}
