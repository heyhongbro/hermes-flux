import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  TELEMETRY_CONSENT_SCHEMA_VERSION,
  type SanitizedStackFrame,
  type TelemetryConsentChoice,
  type TelemetryConsentState,
  type TelemetryErrorCategory,
  type TelemetryQueuedBatch,
} from '@hermes-flux/core';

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
        consentSchemaVersion:
          typeof parsed.consentSchemaVersion === 'number'
            ? parsed.consentSchemaVersion
            : TELEMETRY_CONSENT_SCHEMA_VERSION,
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
      return readDisk().pendingQueue;
    },
    savePendingQueue(items: TelemetryQueuedBatch[]): void {
      const d = readDisk();
      d.pendingQueue = d.consent === 'accepted' ? items.slice(-5) : [];
      writeDisk(d);
    },
    writeCrashMarker(marker: DesktopTelemetryCrashMarker): boolean {
      const d = readDisk();
      if (d.consent !== 'accepted') return false;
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
