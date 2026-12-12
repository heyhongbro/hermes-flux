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
  let fsChain: Promise<void> = Promise.resolve();
  const enqueueFsOp = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = fsChain.then(fn, fn);
    fsChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  return {
    telemetryLoadState(): Promise<TelemetryConsentState | null> {
      return enqueueFsOp(async () => {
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
      });
    },

    telemetrySaveState(state: TelemetryConsentState): Promise<void> {
      return enqueueFsOp(async () => {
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
      });
    },

    telemetryLoadPendingQueue(): Promise<TelemetryQueuedBatch[]> {
      return enqueueFsOp(async () => {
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
      });
    },

    telemetrySavePendingQueue(items: TelemetryQueuedBatch[]): Promise<void> {
      return enqueueFsOp(async () => {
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
      });
    },
  };
}
