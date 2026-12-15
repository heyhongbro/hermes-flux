import {
  computeErrorFingerprint,
  generateUuidV4,
  scrubStackTrace,
} from './scrubber.js';
import {
  TELEMETRY_CONSENT_SCHEMA_VERSION,
  type SanitizedStackFrame,
  type TelemetryArch,
  type TelemetryCapabilityFlags,
  type TelemetryConsentChoice,
  type TelemetryConsentState,
  type TelemetryErrorCategory,
  type TelemetryErrorItem,
  type TelemetryIngestPayload,
  type TelemetryPerfItem,
  type TelemetryPerfMetricName,
  type TelemetryPlatform,
  type TelemetryQueuedBatch,
  type TelemetrySentSummary,
  type TelemetryStartupMetrics,
  type TelemetryStateAdapter,
} from './types.js';

export const TELEMETRY_BUCKET_BOUNDS_MS = [
  5, 8, 10, 15, 20, 25, 35, 50, 65, 85, 110, 140, 180, 230, 300, 380, 480, 600, 750, 950, 1200,
  1500, 2000, 2600, 3400, 4400, 5500,
] as const;

export const TELEMETRY_BUCKET_COUNT = 28;
const MAX_OFFLINE_QUEUE = 5;
const OFFLINE_QUEUE_TTL_MS = 24 * 3_600_000;
const PERIODIC_FLUSH_MS = 15 * 60_000;
const ERROR_DEDUP_WINDOW_MS = 5 * 60_000;
const ERROR_DEBOUNCE_MS = 30_000;
const STARTUP_PING_DELAY_MS = 20_000;
const MAX_SENT_SUMMARIES = 20;

export function telemetryBucketIndex(ms: number): number {
  const safe = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  for (let i = 0; i < TELEMETRY_BUCKET_BOUNDS_MS.length; i += 1) {
    if (safe <= TELEMETRY_BUCKET_BOUNDS_MS[i]) return i;
  }
  return TELEMETRY_BUCKET_COUNT - 1;
}

function tryUnrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (!timer || typeof timer !== 'object') return;
  const unrefFn: unknown = Reflect.get(timer, 'unref');
  if (typeof unrefFn === 'function') {
    Reflect.apply(unrefFn, timer, []);
  }
}

export function detectRuntimeCapabilities(): TelemetryCapabilityFlags {
  const perf = typeof globalThis.performance !== 'undefined' ? globalThis.performance : undefined;
  const memVal: unknown = perf && 'memory' in perf ? Reflect.get(perf, 'memory') : undefined;
  const hasMemory = typeof memVal === 'object' && memVal !== null;
  let hasLongTask = false;
  try {
    const poCtor: unknown = Reflect.get(globalThis, 'PerformanceObserver');
    if (typeof poCtor === 'function' || (typeof poCtor === 'object' && poCtor !== null)) {
      const supported: unknown = Reflect.get(poCtor, 'supportedEntryTypes');
      hasLongTask = Array.isArray(supported) && supported.includes('longtask');
    }
  // gate-degrade: PerformanceObserver feature probe is best-effort across runtimes
  } catch {
    hasLongTask = false;
  }
  const hasProcessRss =
    typeof process !== 'undefined' && typeof process.memoryUsage === 'function';
  return {
    jsHeap: hasMemory,
    longTask: hasLongTask,
    processRss: hasProcessRss,
    nativeCrashMarker: false,
    granularSocketErrors: false,
  };
}

export interface TelemetryClientOptions {
  controlPlaneUrl: string;
  entityType?: 'client' | 'plugin';
  platform: TelemetryPlatform;
  arch?: TelemetryArch;
  osMajor?: string;
  appVersion: string;
  gatewayVersion?: string;
  buildId?: string;
  capabilityFlags?: TelemetryCapabilityFlags;
  adapter: TelemetryStateAdapter;
  fetchImpl?: typeof fetch;
  now?: () => number;
  startupDelayMs?: number;
  periodicIntervalMs?: number;
  errorDebounceMs?: number;
}

export class TelemetryClient {
  private readonly controlPlaneUrl: string;
  private readonly entityType: 'client' | 'plugin';
  private readonly platform: TelemetryPlatform;
  private readonly arch: TelemetryArch;
  private readonly osMajor: string;
  private readonly appVersion: string;
  private gatewayVersion?: string;
  private readonly buildId?: string;
  private readonly capabilityFlags: TelemetryCapabilityFlags;
  private readonly adapter: TelemetryStateAdapter;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly startupDelayMs: number;
  private readonly periodicIntervalMs: number;
  private readonly errorDebounceMs: number;

  private state: TelemetryConsentState = {
    anonInstallId: '',
    consent: 'accepted',
    consentSchemaVersion: TELEMETRY_CONSENT_SCHEMA_VERSION,
    updatedAtMs: 0,
  };
  private initialized = false;
  private lastFlushAtMs = 0;
  private startupTimer?: ReturnType<typeof setTimeout>;
  private pendingStartupPayload?: TelemetryIngestPayload;
  private errorTimer?: ReturnType<typeof setTimeout>;
  private queueOpChain: Promise<void> = Promise.resolve();

  private readonly perfAgg = new Map<
    TelemetryPerfMetricName,
    { sumMs: number; count: number; buckets: number[] }
  >();
  private readonly errorBatch: TelemetryErrorItem[] = [];
  private readonly errorLastSeenMs = new Map<string, number>();
  private readonly sentSummaries: TelemetrySentSummary[] = [];

  constructor(opts: TelemetryClientOptions) {
    this.controlPlaneUrl = opts.controlPlaneUrl.replace(/\/+$/, '');
    this.entityType = opts.entityType ?? 'client';
    this.platform = opts.platform;
    this.arch = opts.arch ?? 'unknown';
    this.osMajor = opts.osMajor ?? '';
    this.appVersion = opts.appVersion;
    this.gatewayVersion = opts.gatewayVersion;
    this.buildId = opts.buildId;
    this.capabilityFlags = opts.capabilityFlags ?? detectRuntimeCapabilities();
    this.adapter = opts.adapter;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.now = opts.now ?? (() => Date.now());
    this.startupDelayMs = opts.startupDelayMs ?? STARTUP_PING_DELAY_MS;
    this.periodicIntervalMs = opts.periodicIntervalMs ?? PERIODIC_FLUSH_MS;
    this.errorDebounceMs = opts.errorDebounceMs ?? ERROR_DEBOUNCE_MS;
    this.lastFlushAtMs = this.now();
  }

  private enqueueStorageOp<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queueOpChain.then(fn, fn);
    this.queueOpChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async init(): Promise<TelemetryConsentState> {
    const loaded = await this.adapter.loadState();
    if (loaded && loaded.anonInstallId) {
      const migratedFromUnset = loaded.consent === 'unset';
      this.state = {
        anonInstallId: loaded.anonInstallId,
        consent: loaded.consent === 'declined' ? 'declined' : 'accepted',
        consentSchemaVersion: migratedFromUnset
          ? TELEMETRY_CONSENT_SCHEMA_VERSION
          : Number.isInteger(loaded.consentSchemaVersion)
            ? loaded.consentSchemaVersion
            : 0,
        updatedAtMs: loaded.updatedAtMs || this.now(),
      };
      if (migratedFromUnset) {
        await this.adapter.saveState(this.state);
      }
    } else {
      this.state = {
        anonInstallId: generateUuidV4(),
        consent: 'accepted',
        consentSchemaVersion: TELEMETRY_CONSENT_SCHEMA_VERSION,
        updatedAtMs: this.now(),
      };
      await this.adapter.saveState(this.state);
    }
    this.initialized = true;

    if (this.isConsented()) {
      const marker = await this.adapter.consumeCrashMarker?.();
      if (marker) {
        this.recordError({
          category: marker.category,
          code: marker.code,
          preScrubbedFrames: marker.stack,
        });
        await this.flushErrors();
      }
      await this.flushOnResume();
    }
    return this.getState();
  }

  isConsented(): boolean {
    return (
      this.state.consent === 'accepted' &&
      Number.isInteger(this.state.consentSchemaVersion) &&
      this.state.consentSchemaVersion >= TELEMETRY_CONSENT_SCHEMA_VERSION
    );
  }

  needsConsentPrompt(): boolean {
    return false;
  }

  getState(): TelemetryConsentState {
    return { ...this.state };
  }

  getRecentSentSummaries(): readonly TelemetrySentSummary[] {
    return this.sentSummaries;
  }

  async setConsent(choice: Exclude<TelemetryConsentChoice, 'unset'>): Promise<void> {
    if (!this.state.anonInstallId) {
      this.state.anonInstallId = generateUuidV4();
    }
    this.state = {
      anonInstallId: this.state.anonInstallId,
      consent: choice,
      consentSchemaVersion: TELEMETRY_CONSENT_SCHEMA_VERSION,
      updatedAtMs: this.now(),
    };
    if (choice === 'declined') {
      this.clearAllQueues();
    }
    await this.enqueueStorageOp(async () => {
      await this.adapter.saveState(this.state);
      if (choice === 'declined') {
        this.clearAllQueues();
        await this.adapter.savePendingQueue([]);
        await this.adapter.consumeCrashMarker?.();
      }
    });
  }

  setGatewayVersion(version: string | undefined): void {
    const clean = typeof version === 'string' ? version.trim() : '';
    this.gatewayVersion = clean || undefined;
  }

  syncAnonId(anonInstallId: string): void {
    if (!anonInstallId) return;
    this.state = {
      ...this.state,
      anonInstallId,
      updatedAtMs: this.now(),
    };
    if (this.pendingStartupPayload) {
      this.pendingStartupPayload = {
        ...this.pendingStartupPayload,
        anon_id: anonInstallId,
      };
    }
  }

  async resetAnonId(): Promise<string> {
    const nextId = generateUuidV4();
    this.syncAnonId(nextId);
    await this.enqueueStorageOp(() => this.adapter.saveState(this.state));
    return this.state.anonInstallId;
  }

  private clearAllQueues(): void {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = undefined;
    }
    this.pendingStartupPayload = undefined;
    if (this.errorTimer) {
      clearTimeout(this.errorTimer);
      this.errorTimer = undefined;
    }
    this.perfAgg.clear();
    this.errorBatch.length = 0;
  }

  private buildBasePayload(): TelemetryIngestPayload {
    return {
      schema_version: 1,
      anon_id: this.state.anonInstallId,
      entity_type: this.entityType,
      platform: this.platform,
      arch: this.arch,
      os_major: this.osMajor,
      app_version: this.appVersion,
      ...(this.gatewayVersion ? { gateway_version: this.gatewayVersion } : {}),
      ...(this.buildId ? { build_id: this.buildId } : {}),
      capability_flags: this.capabilityFlags,
    };
  }

  recordStartup(metrics: TelemetryStartupMetrics): void {
    if (!this.isConsented()) return;
    if (this.startupTimer) clearTimeout(this.startupTimer);
    const startup: TelemetryIngestPayload['startup'] = {};
    if (typeof metrics.cold_start_ms === 'number' && Number.isFinite(metrics.cold_start_ms) && metrics.cold_start_ms >= 0) {
      startup.cold_start_ms = Math.round(metrics.cold_start_ms);
    }
    if (typeof metrics.first_render_ms === 'number' && Number.isFinite(metrics.first_render_ms) && metrics.first_render_ms >= 0) {
      startup.first_render_ms = Math.round(metrics.first_render_ms);
    }
    if (typeof metrics.cache_hydrate_ms === 'number' && Number.isFinite(metrics.cache_hydrate_ms) && metrics.cache_hydrate_ms >= 0) {
      startup.cache_hydrate_ms = Math.round(metrics.cache_hydrate_ms);
    }
    const payload: TelemetryIngestPayload = {
      ...this.buildBasePayload(),
      ...(Object.keys(startup).length > 0 ? { startup } : {}),
    };
    if (this.startupDelayMs <= 0) {
      this.pendingStartupPayload = undefined;
      void this.sendOrQueue('startup', payload);
      return;
    }
    this.pendingStartupPayload = payload;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = undefined;
      this.pendingStartupPayload = undefined;
      if (this.isConsented()) {
        void this.sendOrQueue('startup', {
          ...payload,
          anon_id: this.state.anonInstallId,
        });
      }
    }, this.startupDelayMs);
    tryUnrefTimer(this.startupTimer);
  }

  recordPerfSample(metric: TelemetryPerfMetricName, valueMs: number | null | undefined): void {
    if (!this.isConsented()) return;
    if (typeof valueMs !== 'number' || !Number.isFinite(valueMs) || valueMs < 0 || valueMs > 600_000) {
      return;
    }
    let cur = this.perfAgg.get(metric);
    if (!cur) {
      cur = { sumMs: 0, count: 0, buckets: new Array<number>(TELEMETRY_BUCKET_COUNT).fill(0) };
      this.perfAgg.set(metric, cur);
    }
    cur.sumMs += Math.round(valueMs);
    cur.count += 1;
    cur.buckets[telemetryBucketIndex(valueMs)] += 1;
  }

  recordError(input: {
    category: TelemetryErrorCategory;
    code: string;
    rawStack?: string;
    preScrubbedFrames?: SanitizedStackFrame[];
  }): boolean {
    if (!this.isConsented()) return false;
    const safeCode = input.code.trim().replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 64) || 'ERR_UNKNOWN';
    const stack = input.preScrubbedFrames ?? scrubStackTrace(input.rawStack);
    const fingerprint = computeErrorFingerprint(input.category, safeCode, stack);
    const nowMs = this.now();
    const prevSeen = this.errorLastSeenMs.get(fingerprint);
    if (prevSeen !== undefined && nowMs - prevSeen < ERROR_DEDUP_WINDOW_MS) {
      return false;
    }
    this.errorLastSeenMs.set(fingerprint, nowMs);
    if (this.errorLastSeenMs.size > 500) {
      const oldest = this.errorLastSeenMs.keys().next().value;
      if (oldest) this.errorLastSeenMs.delete(oldest);
    }

    const existing = this.errorBatch.find((e) => e.fingerprint === fingerprint);
    if (existing) {
      existing.count += 1;
    } else if (this.errorBatch.length < 20) {
      this.errorBatch.push({
        category: input.category,
        code: safeCode,
        fingerprint,
        count: 1,
        stack,
      });
    }

    if (!this.errorTimer) {
      if (this.errorDebounceMs <= 0) {
        void this.flushErrors();
      } else {
        this.errorTimer = setTimeout(() => {
          this.errorTimer = undefined;
          void this.flushErrors();
        }, this.errorDebounceMs);
        tryUnrefTimer(this.errorTimer);
      }
    }
    return true;
  }

  async flushErrors(): Promise<void> {
    if (this.errorTimer) {
      clearTimeout(this.errorTimer);
      this.errorTimer = undefined;
    }
    if (!this.isConsented() || this.errorBatch.length === 0) return;
    const errors = this.errorBatch.splice(0, 20);
    await this.sendOrQueue('error', {
      ...this.buildBasePayload(),
      errors,
    });
  }

  private drainPerfPayload(): TelemetryIngestPayload | null {
    if (this.perfAgg.size === 0) return null;
    const perf: TelemetryPerfItem[] = [];
    for (const [metric, agg] of this.perfAgg.entries()) {
      perf.push({
        metric,
        sum_ms: agg.sumMs,
        count: agg.count,
        buckets: agg.buckets,
      });
    }
    this.perfAgg.clear();
    return {
      ...this.buildBasePayload(),
      perf,
    };
  }

  async maybeFlushPeriodic(force = false): Promise<boolean> {
    if (!this.isConsented()) return false;
    const nowMs = this.now();
    if (!force && nowMs - this.lastFlushAtMs < this.periodicIntervalMs) {
      return false;
    }
    const payload = this.drainPerfPayload();
    if (!payload) {
      // Idle zero-packet: do not send anything when no perf samples exist
      return false;
    }
    this.lastFlushAtMs = nowMs;
    return this.sendOrQueue('periodic', payload);
  }

  /**
   * Mobile / lifecycle pause: persist pending data locally WITHOUT attempting network calls.
   */
  async persistQueueOnPause(): Promise<void> {
    return this.enqueueStorageOp(async () => {
      if (!this.isConsented()) return;
      if (this.startupTimer) {
        clearTimeout(this.startupTimer);
        this.startupTimer = undefined;
      }
      if (this.errorTimer) {
        clearTimeout(this.errorTimer);
        this.errorTimer = undefined;
      }
      const existing = await this.adapter.loadPendingQueue();
      if (!this.isConsented()) return;
      const nowMs = this.now();
      const fresh = existing.filter((b) => nowMs - b.queuedAtMs <= OFFLINE_QUEUE_TTL_MS);

      if (this.pendingStartupPayload) {
        fresh.push({
          queuedAtMs: nowMs,
          kind: 'startup',
          payload: { ...this.pendingStartupPayload, anon_id: this.state.anonInstallId },
        });
        this.pendingStartupPayload = undefined;
      }
      const perfPayload = this.drainPerfPayload();
      if (perfPayload) {
        fresh.push({ queuedAtMs: nowMs, kind: 'periodic', payload: perfPayload });
      }
      if (this.errorBatch.length > 0) {
        const errors = this.errorBatch.splice(0, 20);
        fresh.push({
          queuedAtMs: nowMs,
          kind: 'error',
          payload: { ...this.buildBasePayload(), errors },
        });
      }
      if (!this.isConsented()) return;
      await this.adapter.savePendingQueue(fresh.slice(-MAX_OFFLINE_QUEUE));
    });
  }

  async flushOnResume(): Promise<void> {
    return this.enqueueStorageOp(async () => {
      if (!this.isConsented()) return;
      const nowMs = this.now();
      const queued = (await this.adapter.loadPendingQueue()).filter(
        (b) => nowMs - b.queuedAtMs <= OFFLINE_QUEUE_TTL_MS,
      );
      if (queued.length === 0 || !this.isConsented()) return;

      const remaining: TelemetryQueuedBatch[] = [];
      for (let i = 0; i < queued.length; i += 1) {
        if (!this.isConsented()) {
          await this.adapter.savePendingQueue([]);
          return;
        }
        const ok = await this.postPayload(queued[i].payload);
        if (!this.isConsented()) {
          await this.adapter.savePendingQueue([]);
          return;
        }
        if (!ok) {
          remaining.push(...queued.slice(i));
          break;
        }
        this.recordSentSummary(queued[i].kind ?? 'periodic', queued[i].payload);
      }
      if (!this.isConsented()) {
        await this.adapter.savePendingQueue([]);
        return;
      }
      await this.adapter.savePendingQueue(remaining.slice(-MAX_OFFLINE_QUEUE));
    });
  }

  private recordSentSummary(kind: 'startup' | 'periodic' | 'error', payload: TelemetryIngestPayload): void {
    this.sentSummaries.push({ sentAtMs: this.now(), kind, payload });
    if (this.sentSummaries.length > MAX_SENT_SUMMARIES) {
      this.sentSummaries.shift();
    }
  }

  private async postPayload(payload: TelemetryIngestPayload): Promise<boolean> {
    if (!this.isConsented() || !this.controlPlaneUrl) return false;
    try {
      const res = await this.fetchImpl(`${this.controlPlaneUrl}/v1/telemetry/ingest`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'omit',
        body: JSON.stringify(payload),
      });
      return res.ok || res.status === 202;
    // gate-degrade: telemetry HTTP delivery failure triggers offline queue fallback
    } catch {
      return false;
    }
  }

  private async sendOrQueue(kind: 'startup' | 'periodic' | 'error', payload: TelemetryIngestPayload): Promise<boolean> {
    if (!this.isConsented()) return false;
    const sent = await this.postPayload(payload);
    if (sent) {
      this.recordSentSummary(kind, payload);
      return true;
    }
    return this.enqueueStorageOp(async () => {
      if (!this.isConsented()) return false;
      const existing = await this.adapter.loadPendingQueue();
      if (!this.isConsented()) return false;
      const nowMs = this.now();
      const fresh = existing.filter((b) => nowMs - b.queuedAtMs <= OFFLINE_QUEUE_TTL_MS);
      fresh.push({ queuedAtMs: nowMs, kind, payload });
      await this.adapter.savePendingQueue(fresh.slice(-MAX_OFFLINE_QUEUE));
      return false;
    });
  }

  dispose(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer);
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.startupTimer = undefined;
    this.errorTimer = undefined;
  }
}
