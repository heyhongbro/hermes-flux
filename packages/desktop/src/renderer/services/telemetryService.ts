import {
  buildSanitizedDiagnosticBundle,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  scrubTextTokens,
  TelemetryClient,
  type SanitizedStackFrame,
  type TelemetryArch,
  type TelemetryConsentChoice,
  type TelemetryConsentState,
  type TelemetryErrorCategory,
  type TelemetryPlatform,
  type TelemetryQueuedBatch,
  type TelemetryStateAdapter,
} from '@hermes-flux/core';
import {
  mountTelemetryConsentModal,
  type SettingsSnapshot,
} from '@hermes-flux/ui';

export type TelemetrySettingsSnapshot = NonNullable<SettingsSnapshot['telemetry']>;
import type { HermesDesktopBridge } from '../../preload/index.js';
import type { AppState } from '../state/appState.js';

declare const __HERMES_BUILD_ID__: string | undefined;

const LOCAL_STATE_KEY = 'hermes_flux_telemetry_state';
const LOCAL_QUEUE_KEY = 'hermes_flux_telemetry_queue';
const ENDPOINT_OVERRIDE_KEY = 'hermes_flux_telemetry_endpoint_override';
const PERIODIC_FLUSH_MS = 15 * 60_000;
const LOOPBACK_ENDPOINT_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/;

interface MobileTelemetryBridgeShape {
  getSystemInfo?: () => Promise<{
    platform?: string;
    arch?: string;
    osVersion?: string;
    appVersion?: string;
  }>;
  telemetryLoadState?: () => Promise<TelemetryConsentState | null>;
  telemetrySaveState?: (state: TelemetryConsentState) => Promise<void>;
  telemetryLoadPendingQueue?: () => Promise<TelemetryQueuedBatch[]>;
  telemetrySavePendingQueue?: (items: TelemetryQueuedBatch[]) => Promise<void>;
  onTelemetryLifecycle?: (handlers: {
    onPause?: () => void | Promise<void>;
    onResume?: () => void | Promise<void>;
  }) => () => void;
  saveFile?: (opts: { fileName: string; content: string; isBase64?: boolean }) => Promise<{ success?: boolean }>;
}

interface RecentLocalError {
  ts: number;
  category: string;
  code: string;
  message?: string;
  stack?: string;
}

export interface TelemetryServiceDeps {
  readonly getState: () => AppState;
  readonly getDesktopApi: () => HermesDesktopBridge | undefined;
  readonly render: () => void;
  readonly now?: () => number;
}

export interface TelemetryService {
  init(): Promise<void>;
  notifyOnboardingComplete(): void;
  syncPromptVisibility(): void;
  setGatewayVersion(version: string | undefined): void;
  getSnapshot(): TelemetrySettingsSnapshot;
  setEnabled(enabled: boolean): Promise<void>;
  resetAnonId(): Promise<void>;
  exportDiagnostics(): Promise<boolean>;
  captureError(category: TelemetryErrorCategory, code: string, err: unknown): void;
  dispose(): void;
}

function getMobileBridge(): MobileTelemetryBridgeShape | undefined {
  const raw: unknown = Reflect.get(globalThis, 'hermesMobile');
  return raw && typeof raw === 'object' ? (raw as MobileTelemetryBridgeShape) : undefined;
}

function isPromptSuppressed(): boolean {
  const suppressed = Reflect.get(globalThis, '__hermesSuppressTelemetryPrompt') === true;
  if (!suppressed) return false;
  try {
    const params = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    return !params.has('telemetryPrompt');
  // gate-degrade: URLSearchParams parsing fallback preserves prompt suppression safely
  } catch {
    return true;
  }
}

function resolveTelemetryEndpoint(): string {
  const globalOverride: unknown = Reflect.get(globalThis, '__HERMES_TELEMETRY_ENDPOINT__');
  if (typeof globalOverride === 'string' && LOOPBACK_ENDPOINT_RE.test(globalOverride.trim())) {
    return globalOverride.trim();
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = (localStorage.getItem(ENDPOINT_OVERRIDE_KEY) || '').trim();
      if (LOOPBACK_ENDPOINT_RE.test(stored)) return stored;
    }
  // gate-degrade: localStorage may be unavailable in restricted contexts; fall back to default URL
  } catch {
    return DEFAULT_RELAY_CONTROL_PLANE_URL;
  }
  return DEFAULT_RELAY_CONTROL_PLANE_URL;
}

function normalizeArch(raw: string | undefined): TelemetryArch {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'arm64' || s === 'aarch64') return 'arm64';
  if (s === 'x64' || s === 'x86_64' || s === 'amd64') return 'x86_64';
  if (s === 'ia32' || s === 'x86') return 'ia32';
  if (s === 'arm') return 'arm';
  return 'unknown';
}

export function formatOsMajor(platform: TelemetryPlatform, rawOsVersion: string | undefined): string {
  const raw = String(rawOsVersion || '').trim();
  if (!raw) return '';
  if (platform === 'android') {
    const m = /Android\s+([0-9]+(?:\.[0-9]+)?)/i.exec(raw);
    return m ? `Android ${m[1]}`.slice(0, 32) : 'Android';
  }
  if (platform === 'ios') {
    const m = /(?:iPhone\s+OS|CPU\s+OS|iOS)\s+([0-9_]+)/i.exec(raw);
    return m ? `iOS ${m[1].replace(/_/g, '.')}`.slice(0, 32) : 'iOS';
  }
  return raw.slice(0, 32);
}

function mapPlatform(raw: string | undefined): TelemetryPlatform {
  const s = (raw || '').trim().toLowerCase();
  if (s === 'windows' || s === 'win32') return 'desktop_win';
  if (s === 'macos' || s === 'darwin') return 'desktop_mac';
  if (s === 'linux') return 'desktop_linux';
  if (s === 'ios') return 'ios';
  if (s === 'android') return 'android';
  return 'web';
}

function createStateAdapter(desktopApi: HermesDesktopBridge | undefined, mobileBridge: MobileTelemetryBridgeShape | undefined): {
  adapter: TelemetryStateAdapter;
  useDesktopReset: boolean;
} {
  if (desktopApi?.telemetryGetState && desktopApi.telemetrySetConsent) {
    return {
      useDesktopReset: true,
      adapter: {
        loadState: () => desktopApi.telemetryGetState!(),
        saveState: async (state) => {
          if (state.consent === 'accepted' || state.consent === 'declined') {
            await desktopApi.telemetrySetConsent!(state.consent);
          }
        },
        loadPendingQueue: async () => (await desktopApi.telemetryLoadQueue?.()) ?? [],
        savePendingQueue: async (items) => {
          await desktopApi.telemetrySaveQueue?.(items);
        },
        consumeCrashMarker: async () => {
          const marker = await desktopApi.telemetryConsumeCrashMarker?.();
          if (!marker) return null;
          return {
            category: marker.category as TelemetryErrorCategory,
            code: marker.code,
            stack: Array.isArray(marker.stack) ? (marker.stack as SanitizedStackFrame[]) : [],
          };
        },
      },
    };
  }

  if (mobileBridge?.telemetryLoadState && mobileBridge.telemetrySaveState) {
    return {
      useDesktopReset: false,
      adapter: {
        loadState: () => mobileBridge.telemetryLoadState!(),
        saveState: (state) => mobileBridge.telemetrySaveState!(state),
        loadPendingQueue: async () => (await mobileBridge.telemetryLoadPendingQueue?.()) ?? [],
        savePendingQueue: async (items) => {
          await mobileBridge.telemetrySavePendingQueue?.(items);
        },
      },
    };
  }

  return {
    useDesktopReset: false,
    adapter: {
      async loadState(): Promise<TelemetryConsentState | null> {
        try {
          if (typeof localStorage === 'undefined') return null;
          const raw = localStorage.getItem(LOCAL_STATE_KEY);
          return raw ? (JSON.parse(raw) as TelemetryConsentState) : null;
        // gate-degrade: invalid localStorage telemetry JSON resets to unset state
        } catch {
          return null;
        }
      },
      async saveState(state: TelemetryConsentState): Promise<void> {
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(state));
          }
        } catch (err) {
          console.warn('[Telemetry] localStorage saveState note:', err);
        }
      },
      async loadPendingQueue(): Promise<TelemetryQueuedBatch[]> {
        try {
          if (typeof localStorage === 'undefined') return [];
          const raw = localStorage.getItem(LOCAL_QUEUE_KEY);
          const parsed: unknown = raw ? JSON.parse(raw) : [];
          return Array.isArray(parsed) ? (parsed as TelemetryQueuedBatch[]) : [];
        // gate-degrade: invalid localStorage telemetry queue JSON resets to empty queue
        } catch {
          return [];
        }
      },
      async savePendingQueue(items: TelemetryQueuedBatch[]): Promise<void> {
        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(LOCAL_QUEUE_KEY, JSON.stringify(items.slice(-5)));
          }
        } catch (err) {
          console.warn('[Telemetry] localStorage savePendingQueue note:', err);
        }
      },
    },
  };
}

export function createTelemetryService(deps: TelemetryServiceDeps): TelemetryService {
  const bootT0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const buildId = typeof __HERMES_BUILD_ID__ === 'string' && __HERMES_BUILD_ID__ ? __HERMES_BUILD_ID__ : 'dev';
  const now = deps.now ?? (() => Date.now());
  const recentErrors: RecentLocalError[] = [];

  let client: TelemetryClient | null = null;
  let useDesktopReset = false;
  let initialized = false;
  let platform: TelemetryPlatform = mapPlatform(deps.getState().platform);
  let appVersion = deps.getState().appVersion || '0.1.4';
  let osMajor = '';
  let periodicTimer: ReturnType<typeof setInterval> | null = null;
  let longTaskObserver: PerformanceObserver | null = null;
  let unbindMobileLifecycle: (() => void) | null = null;
  let updateConsentModal: (() => void) | null = null;
  let modalOpen = false;
  let onboardingDismissed = false;
  let disposed = false;
  let bootElapsedMs = 0;

  const isOnboardingCurrentlyVisible = (): boolean => {
    if (typeof document === 'undefined') return false;
    return Boolean(
      document.getElementById('react-onboarding-host')?.isConnected ||
        document.querySelector('[data-testid="mobile-onboarding-page"]'),
    );
  };

  const renderModal = (): void => {
    if (typeof document === 'undefined' || !document.body) return;
    if (!updateConsentModal && modalOpen) {
      let host = document.getElementById('react-telemetry-consent-host');
      if (!host) {
        host = document.createElement('div');
        host.id = 'react-telemetry-consent-host';
        host.style.display = 'contents';
        document.body.appendChild(host);
      }
      updateConsentModal = mountTelemetryConsentModal(host, () => ({
        open: modalOpen,
        appVersion,
        platform,
        buildId,
        onAccept: () => {
          void handleConsentChoice('accepted');
        },
        onDecline: () => {
          void handleConsentChoice('declined');
        },
      }));
      return;
    }
    updateConsentModal?.();
  };

  const handleConsentChoice = async (choice: Exclude<TelemetryConsentChoice, 'unset'>): Promise<void> => {
    if (!client) return;
    await client.setConsent(choice);
    modalOpen = false;
    renderModal();
    if (choice === 'accepted') {
      client.recordStartup({ cold_start_ms: bootElapsedMs, first_render_ms: bootElapsedMs });
    }
    deps.render();
  };

  const syncPromptVisibility = (): void => {
    if (!initialized || !client || disposed) return;
    const state = deps.getState();
    const activeSlot =
      state.gatewayHealthSummary?.slots?.find((s) => s.connected) ??
      state.gatewayHealthSummary?.slots?.[0];
    if (activeSlot?.version) {
      client.setGatewayVersion(activeSlot.version);
    }
    const shouldPrompt =
      client.needsConsentPrompt() &&
      !isPromptSuppressed() &&
      !isOnboardingCurrentlyVisible() &&
      !state.isSettingsOpen &&
      (state.gatewayConnected || onboardingDismissed);
    if (shouldPrompt !== modalOpen) {
      modalOpen = shouldPrompt;
      renderModal();
    } else if (modalOpen) {
      renderModal();
    }
  };

  const captureError = (category: TelemetryErrorCategory, code: string, err: unknown): void => {
    const message = err instanceof Error ? err.message : String(err || '');
    const stack = err instanceof Error ? err.stack : undefined;
    recentErrors.push({
      ts: now(),
      category,
      code,
      message: scrubTextTokens(message),
      stack,
    });
    if (recentErrors.length > 30) recentErrors.shift();
    client?.recordError({ category, code, rawStack: stack });
  };

  const onWindowError = (ev: ErrorEvent): void => {
    const rawCode =
      ev.error && typeof ev.error === 'object' ? Reflect.get(ev.error, 'code') : undefined;
    const code = rawCode
      ? String(rawCode)
      : ev.error instanceof Error && ev.error.name
        ? ev.error.name
        : 'JS_ERROR';
    captureError('js_uncaught', code, ev.error ?? ev.message);
  };

  const onUnhandledRejection = (ev: PromiseRejectionEvent): void => {
    const reason = ev.reason;
    const rawCode = reason && typeof reason === 'object' ? Reflect.get(reason, 'code') : undefined;
    const code = rawCode
      ? String(rawCode)
      : reason instanceof Error && reason.name
        ? reason.name
        : 'UNHANDLED_REJECTION';
    captureError('unhandled_rejection', code, reason);
  };

  const onVisibilityChange = (): void => {
    if (!client || typeof document === 'undefined') return;
    if (document.visibilityState === 'hidden') {
      void client.persistQueueOnPause();
    } else if (document.visibilityState === 'visible') {
      void client.flushOnResume();
    }
  };

  async function init(): Promise<void> {
    if (disposed || initialized) return;
    const desktopApi = deps.getDesktopApi();
    const mobileBridge = getMobileBridge();

    let arch: TelemetryArch = 'unknown';
    try {
      const info = desktopApi?.getSystemInfo
        ? await desktopApi.getSystemInfo()
        : mobileBridge?.getSystemInfo
          ? await mobileBridge.getSystemInfo()
          : null;
      if (info) {
        platform = mapPlatform(info.platform);
        arch = normalizeArch(info.arch);
        osMajor = formatOsMajor(platform, info.osVersion);
        if (info.appVersion) appVersion = info.appVersion;
      }
    } catch (err) {
      console.warn('[Telemetry] getSystemInfo note:', err);
    }
    if (disposed) return;

    const endpoint = resolveTelemetryEndpoint();
    const { adapter, useDesktopReset: desktopReset } = createStateAdapter(desktopApi, mobileBridge);
    useDesktopReset = desktopReset;

    const desktopFetch: typeof fetch | undefined = desktopApi?.telemetrySend
      ? async (_input, init) => {
          const parsedBody: unknown = JSON.parse(String(init?.body || '{}'));
          const res = await desktopApi.telemetrySend!(`${endpoint}/v1/telemetry/ingest`, parsedBody);
          return new Response(JSON.stringify({ ok: res.ok }), {
            status: res.status || (res.ok ? 200 : 503),
            headers: { 'content-type': 'application/json' },
          });
        }
      : undefined;

    client = new TelemetryClient({
      controlPlaneUrl: endpoint,
      entityType: 'client',
      platform,
      arch,
      osMajor,
      appVersion,
      buildId,
      adapter,
      ...(desktopFetch ? { fetchImpl: desktopFetch } : {}),
      now,
    });

    await client.init();
    if (disposed) {
      client.dispose();
      client = null;
      return;
    }
    initialized = true;

    bootElapsedMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - bootT0));
    if (client.isConsented()) {
      client.recordStartup({ cold_start_ms: bootElapsedMs, first_render_ms: bootElapsedMs });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('error', onWindowError);
      window.addEventListener('unhandledrejection', onUnhandledRejection);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (mobileBridge?.onTelemetryLifecycle) {
      unbindMobileLifecycle = mobileBridge.onTelemetryLifecycle({
        onPause: () => client?.persistQueueOnPause(),
        onResume: () => client?.flushOnResume(),
      });
    }

    try {
      const POCtor: unknown = Reflect.get(globalThis, 'PerformanceObserver');
      if (typeof POCtor === 'function') {
        const supported: unknown = Reflect.get(POCtor, 'supportedEntryTypes');
        if (Array.isArray(supported) && supported.includes('longtask')) {
          const obs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              client?.recordPerfSample('long_task_count', 1);
              client?.recordPerfSample('long_task_max_ms', entry.duration);
            }
          });
          obs.observe({ entryTypes: ['longtask'] });
          longTaskObserver = obs;
        }
      }
    // gate-degrade: PerformanceObserver longtask instrumentation is best-effort across WebViews
    } catch {
      longTaskObserver = null;
    }

    periodicTimer = setInterval(() => {
      void client?.maybeFlushPeriodic();
    }, PERIODIC_FLUSH_MS);
    if (periodicTimer && typeof periodicTimer === 'object') {
      const unrefFn: unknown = Reflect.get(periodicTimer, 'unref');
      if (typeof unrefFn === 'function') {
        Reflect.apply(unrefFn, periodicTimer, []);
      }
    }

    syncPromptVisibility();
    deps.render();
  }

  return {
    init,
    notifyOnboardingComplete: () => {
      onboardingDismissed = true;
      syncPromptVisibility();
    },
    syncPromptVisibility,
    setGatewayVersion: (version) => {
      client?.setGatewayVersion(version);
    },
    getSnapshot: (): TelemetrySettingsSnapshot => {
      const st = client?.getState();
      return {
        enabled: Boolean(client?.isConsented()),
        anonIdShort: st?.anonInstallId ? st.anonInstallId.slice(0, 8) : '',
        recentSummaries: client ? [...client.getRecentSentSummaries()] : [],
      };
    },
    setEnabled: async (enabled: boolean) => {
      if (!client) return;
      await client.setConsent(enabled ? 'accepted' : 'declined');
      modalOpen = false;
      renderModal();
      deps.render();
    },
    resetAnonId: async () => {
      if (!client) return;
      if (useDesktopReset && deps.getDesktopApi()?.telemetryResetAnonId) {
        const updated = await deps.getDesktopApi()!.telemetryResetAnonId!();
        client.syncAnonId(updated.anonInstallId);
      } else {
        await client.resetAnonId();
      }
      deps.render();
    },
    exportDiagnostics: async (): Promise<boolean> => {
      const bundle = buildSanitizedDiagnosticBundle({
        appVersion,
        buildId,
        platform,
        osMajor,
        recentTelemetry: client?.getRecentSentSummaries() ?? [],
        recentErrors: [...recentErrors],
      });
      const content = JSON.stringify(bundle, null, 2);
      const desktopApi = deps.getDesktopApi();
      if (desktopApi?.saveFile) {
        const res = await desktopApi.saveFile({
          fileName: 'hermes-diagnostics.json',
          content,
        });
        return Boolean(res?.success);
      }
      const mobileBridge = getMobileBridge();
      if (mobileBridge?.saveFile) {
        const res = await mobileBridge.saveFile({
          fileName: 'hermes-diagnostics.json',
          content,
        });
        return Boolean(res?.success);
      }
      if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([content], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'hermes-diagnostics.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
      }
      return false;
    },
    captureError,
    dispose: () => {
      disposed = true;
      modalOpen = false;
      renderModal();
      updateConsentModal = null;
      if (typeof document !== 'undefined') {
        document.getElementById('react-telemetry-consent-host')?.remove();
      }
      if (periodicTimer) clearInterval(periodicTimer);
      periodicTimer = null;
      longTaskObserver?.disconnect();
      longTaskObserver = null;
      unbindMobileLifecycle?.();
      unbindMobileLifecycle = null;
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('error', onWindowError);
        window.removeEventListener('unhandledrejection', onUnhandledRejection);
      }
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      client?.dispose();
    },
  };
}
