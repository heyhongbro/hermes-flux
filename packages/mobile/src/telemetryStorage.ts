import type { Directory, Encoding, ReadFileOptions, ReadFileResult, WriteFileOptions } from '@capacitor/filesystem';
import type { TelemetryConsentState, TelemetryQueuedBatch } from '@hermes-flux/core';

export interface MobileTelemetryFilesystem {
  readFile(opts: ReadFileOptions): Promise<ReadFileResult>;
  writeFile(opts: WriteFileOptions): Promise<unknown>;
}

export function createMobileTelemetryStorage(
  filesystemApi: MobileTelemetryFilesystem,
  dataDir: Directory,
  utf8Encoding: Encoding,
  logBridgeDegrade: (err: unknown) => void,
): {
  telemetryLoadState: () => Promise<TelemetryConsentState | null>;
  telemetrySaveState: (state: TelemetryConsentState) => Promise<void>;
  telemetryLoadPendingQueue: () => Promise<TelemetryQueuedBatch[]>;
  telemetrySavePendingQueue: (items: TelemetryQueuedBatch[]) => Promise<void>;
} {
  return {
    async telemetryLoadState(): Promise<TelemetryConsentState | null> {
      try {
        const res = await filesystemApi.readFile({
          path: 'telemetry-state.json',
          directory: dataDir,
          encoding: utf8Encoding,
        });
        return typeof res.data === 'string'
          ? (JSON.parse(res.data) as TelemetryConsentState)
          : null;
      // gate-degrade: missing or unreadable telemetry-state.json before first consent returns null
      } catch {
        return null;
      }
    },

    async telemetrySaveState(state: TelemetryConsentState): Promise<void> {
      try {
        await filesystemApi.writeFile({
          path: 'telemetry-state.json',
          directory: dataDir,
          data: JSON.stringify(state),
          encoding: utf8Encoding,
          recursive: true,
        });
      } catch (err) {
        logBridgeDegrade(err);
      }
    },

    async telemetryLoadPendingQueue(): Promise<TelemetryQueuedBatch[]> {
      try {
        const res = await filesystemApi.readFile({
          path: 'telemetry-queue.json',
          directory: dataDir,
          encoding: utf8Encoding,
        });
        const parsed = typeof res.data === 'string' ? JSON.parse(res.data) : [];
        return Array.isArray(parsed) ? (parsed as TelemetryQueuedBatch[]) : [];
      // gate-degrade: missing or unreadable telemetry-queue.json on fresh install returns empty queue
      } catch {
        return [];
      }
    },

    async telemetrySavePendingQueue(items: TelemetryQueuedBatch[]): Promise<void> {
      try {
        await filesystemApi.writeFile({
          path: 'telemetry-queue.json',
          directory: dataDir,
          data: JSON.stringify(items.slice(-5)),
          encoding: utf8Encoding,
          recursive: true,
        });
      } catch (err) {
        logBridgeDegrade(err);
      }
    },
  };
}
