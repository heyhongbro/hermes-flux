import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyPrePopSocketError,
  computeErrorFingerprint,
  detectRuntimeCapabilities,
  generateUuidV4,
  scrubStackFile,
  scrubStackTrace,
  telemetryBucketIndex,
  TelemetryClient,
} from '../../dist/index.js';

function createMemoryAdapter(initialState = null) {
  let state = initialState;
  let queue = [];
  let crashMarker = null;
  return {
    get rawState() {
      return state;
    },
    get rawQueue() {
      return queue;
    },
    setCrashMarker(m) {
      crashMarker = m;
    },
    setQueue(q) {
      queue = q;
    },
    async loadState() {
      return state;
    },
    async saveState(s) {
      state = s;
    },
    async loadPendingQueue() {
      return [...queue];
    },
    async savePendingQueue(q) {
      queue = [...q];
    },
    async consumeCrashMarker() {
      const m = crashMarker;
      crashMarker = null;
      return m;
    },
  };
}

function withDefinedGlobal(name, descriptor, fn) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, name);
  const fullDesc =
    'get' in descriptor || 'set' in descriptor
      ? { configurable: true, ...descriptor }
      : { configurable: true, writable: true, ...descriptor };
  Object.defineProperty(globalThis, name, fullDesc);
  try {
    return fn();
  } finally {
    if (prev) {
      Object.defineProperty(globalThis, name, prev);
    } else {
      delete globalThis[name];
    }
  }
}

test('scrubber branches: UUID fallbacks, empty stack parts, >8 frames, extreme line/col, fingerprint fallback, socket error shapes', () => {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  // generateUuidV4 fallback using crypto.getRandomValues (when randomUUID is absent)
  withDefinedGlobal(
    'crypto',
    {
      value: {
        getRandomValues(arr) {
          for (let i = 0; i < arr.length; i += 1) arr[i] = (i * 17 + 3) & 0xff;
          return arr;
        },
      },
    },
    () => {
      const id = generateUuidV4();
      assert.match(id, uuidRegex);
    },
  );

  // generateUuidV4 fallback using Math.random (when crypto is undefined)
  withDefinedGlobal('crypto', { value: undefined }, () => {
    const id = generateUuidV4();
    assert.match(id, uuidRegex);
  });

  // scrubStackFile empty / slash-only paths -> 'unknown'
  assert.equal(scrubStackFile('///'), 'unknown');
  assert.equal(scrubStackFile(''), 'unknown');

  // scrubStackTrace: >8 frames truncation, line=0, col > 1_000_000 clamping
  const lines = [];
  for (let i = 0; i < 12; i += 1) {
    lines.push(`    at fn${i} (/app/file${i}.js:${i === 0 ? 0 : 99_999_999}:${i === 0 ? 0 : 5_000_000})`);
  }
  const frames = scrubStackTrace(lines.join('\n'));
  assert.equal(frames.length, 8);
  assert.equal(frames[0].line, 0);
  assert.equal(frames[0].col, 0);
  assert.equal(frames[1].line, 10_000_000);
  assert.equal(frames[1].col, 1_000_000);
  assert.deepEqual(scrubStackTrace(null), []);

  // computeErrorFingerprint with whitespace-only / sanitized-empty code -> UNKNOWN
  const fpUnknown = computeErrorFingerprint('js_uncaught', '   ', []);
  const fpExplicit = computeErrorFingerprint('js_uncaught', 'UNKNOWN', []);
  assert.equal(fpUnknown, fpExplicit);

  // classifyPrePopSocketError with null, object without code, object with empty code, and non-Error string
  assert.equal(classifyPrePopSocketError(null, true), 'ws_connect_failed_opaque');
  assert.equal(classifyPrePopSocketError({}, true), 'ws_connect_failed_opaque');
  assert.equal(classifyPrePopSocketError({ code: '' }, true), 'ws_connect_failed_opaque');
  assert.equal(classifyPrePopSocketError('EAI_AGAIN lookup failed', true), 'dns_resolve_fail');
  assert.equal(classifyPrePopSocketError({ code: 'ENOTFOUND' }, false), 'ws_connect_failed_opaque');
});

test('client helper branches: telemetryBucketIndex bounds and detectRuntimeCapabilities probes', () => {
  assert.equal(telemetryBucketIndex(NaN), 0);
  assert.equal(telemetryBucketIndex(-10), 0);
  assert.equal(telemetryBucketIndex(999_999), 27);

  // performance without memory + PerformanceObserver with longtask
  withDefinedGlobal('performance', { value: undefined }, () => {
    withDefinedGlobal(
      'PerformanceObserver',
      { value: { supportedEntryTypes: ['longtask', 'measure'] } },
      () => {
        const caps = detectRuntimeCapabilities();
        assert.equal(caps.jsHeap, false);
        assert.equal(caps.longTask, true);
      },
    );
  });

  // performance.memory = null + PerformanceObserver.supportedEntryTypes getter throws
  withDefinedGlobal('performance', { value: { memory: null } }, () => {
    withDefinedGlobal(
      'PerformanceObserver',
      {
        value: {
          get supportedEntryTypes() {
            throw new Error('blocked prop');
          },
        },
      },
      () => {
        const caps = detectRuntimeCapabilities();
        assert.equal(caps.jsHeap, false);
        assert.equal(caps.longTask, false);
      },
    );
  });

  // performance without memory property + PerformanceObserver getter throws
  withDefinedGlobal('performance', { value: {} }, () => {
    withDefinedGlobal(
      'PerformanceObserver',
      {
        get() {
          throw new Error('blocked');
        },
      },
      () => {
        const caps = detectRuntimeCapabilities();
        assert.equal(caps.jsHeap, false);
        assert.equal(caps.longTask, false);
      },
    );
  });
});

test('client branches: timers, tryUnrefTimer non-object, setConsent pre-init, setGatewayVersion, syncAnonId, recordStartup/Error edge cases', async () => {
  let nowMs = 1_750_000_000_000;
  const adapter = createMemoryAdapter(null);
  const posted = [];
  const client = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com/',
    platform: 'desktop_win',
    appVersion: '0.1.4',
    adapter,
    now: () => nowMs,
    startupDelayMs: 5000,
    errorDebounceMs: 5000,
    fetchImpl: async (_url, init) => {
      posted.push(JSON.parse(String(init.body)));
      return new Response('{}', { status: 202 });
    },
  });

  // setConsent before init (anonInstallId empty -> generates UUID)
  await client.setConsent('accepted');
  assert.match(client.getState().anonInstallId, /^[0-9a-f-]{36}$/i);

  // setGatewayVersion with undefined / whitespace
  client.setGatewayVersion('  1.2.3  ');
  client.setGatewayVersion('   ');
  client.setGatewayVersion(undefined);

  // syncAnonId empty string no-op
  const beforeId = client.getState().anonInstallId;
  client.syncAnonId('');
  assert.equal(client.getState().anonInstallId, beforeId);

  // recordStartup empty metrics (no startup key) + re-calling clears previous timer + syncAnonId updates pendingStartupPayload
  client.recordStartup({});
  client.recordStartup({ cold_start_ms: 120, first_render_ms: 240, cache_hydrate_ms: 50 });
  client.syncAnonId('22222222-2222-4222-8222-222222222222');

  // recordError: empty code -> ERR_UNKNOWN, invalid perf sample ignored
  client.recordPerfSample('ws_connect_ms', -1);
  client.recordPerfSample('ws_connect_ms', 700_000);
  client.recordPerfSample('ws_connect_ms', 120);

  // test tryUnrefTimer when setTimeout returns a primitive number
  const origSetTimeout = globalThis.setTimeout;
  let timerCallbacks = [];
  globalThis.setTimeout = (fn) => {
    timerCallbacks.push(fn);
    return 42;
  };
  try {
    assert.equal(client.recordError({ category: 'js_uncaught', code: '   ' }), true);
    // Second error while errorTimer is already set
    assert.equal(client.recordError({ category: 'js_uncaught', code: 'E_SECOND' }), true);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }

  // clearAllQueues via setConsent('declined') clears active startupTimer + errorTimer + perfAgg + errorBatch
  await client.setConsent('declined');
  assert.equal(posted.length, 0);

  // Re-accept and test >500 errorLastSeenMs eviction, >20 batch cap, dedup window expiry -> existing.count += 1, and flushErrors with active errorTimer
  await client.setConsent('accepted');
  // Test errorDebounceMs <= 0 immediate flush path
  const immediateClient = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'desktop_linux',
    appVersion: '0.1.4',
    adapter: createMemoryAdapter({
      anonInstallId: '33333333-3333-4333-8333-333333333333',
      consent: 'accepted',
      consentSchemaVersion: 1,
      updatedAtMs: 1_750_000_000_000,
    }),
    startupDelayMs: 0,
    errorDebounceMs: 0,
    fetchImpl: async (_url, init) => {
      posted.push(JSON.parse(String(init.body)));
      return new Response('{}', { status: 202 });
    },
  });
  await immediateClient.init();
  immediateClient.recordStartup({});
  immediateClient.recordError({ category: 'js_uncaught', code: 'E_IMM' });
  await new Promise((r) => setImmediate(r));
  assert.ok(posted.some((p) => p.errors?.[0]?.code === 'E_IMM'));
  assert.ok(posted.some((p) => !('startup' in p) && !('errors' in p) && !('perf' in p)));

  // Fill >500 errorLastSeenMs entries and >20 errorBatch entries on debounced client
  for (let i = 0; i < 505; i += 1) {
    client.recordError({ category: 'js_uncaught', code: `CODE_${i}` });
  }
  // Advance manual clock past 5-min dedup window WITHOUT flushing so CODE_0 hits existing in errorBatch and increments count
  nowMs += 6 * 60_000;
  client.recordError({ category: 'js_uncaught', code: 'CODE_0' });
  await client.flushErrors();
  const batchSent = posted.find((p) => p.errors?.some((e) => e.code === 'CODE_0'));
  assert.ok(batchSent);
  assert.equal(batchSent.errors.find((e) => e.code === 'CODE_0').count, 2);

  // Fill > 20 sent summaries to exercise MAX_SENT_SUMMARIES shift
  for (let i = 0; i < 22; i += 1) {
    immediateClient.recordPerfSample('ws_connect_ms', 10 + i);
    await immediateClient.maybeFlushPeriodic(true);
  }
  assert.equal(immediateClient.getRecentSentSummaries().length, 20);

  // dispose clears active startupTimer & errorTimer, and dispose when no timers active is safe
  client.dispose();
  client.recordStartup({ cold_start_ms: 10 });
  client.recordError({ category: 'js_uncaught', code: 'E_DISP' });
  client.dispose();
  immediateClient.dispose();
});

test('client branches: persistQueueOnPause, flushOnResume consent revocation races, empty controlPlaneUrl, fetch throw', async () => {
  let nowMs = 1_750_000_000_000;
  let consentToRevokeOnLoad = false;
  let consentToRevokeOnPost = false;
  let clientRef;

  const adapter = {
    state: {
      anonInstallId: '44444444-4444-4444-8444-444444444444',
      consent: 'accepted',
      consentSchemaVersion: 1,
      updatedAtMs: nowMs,
    },
    queue: [],
    async loadState() {
      return this.state;
    },
    async saveState(s) {
      this.state = s;
    },
    async loadPendingQueue() {
      if (consentToRevokeOnLoad) {
        consentToRevokeOnLoad = false;
        void clientRef.setConsent('declined');
      }
      return [...this.queue];
    },
    async savePendingQueue(q) {
      this.queue = [...q];
    },
  };

  let shouldThrowFetch = false;
  clientRef = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'desktop_mac',
    appVersion: '0.1.4',
    adapter,
    now: () => nowMs,
    startupDelayMs: 10_000,
    errorDebounceMs: 10_000,
    fetchImpl: async () => {
      if (consentToRevokeOnPost) {
        consentToRevokeOnPost = false;
        void clientRef.setConsent('declined');
      }
      if (shouldThrowFetch) throw new Error('network down');
      return new Response('{}', { status: 200 });
    },
  });

  await clientRef.init();

  // Pause with pending startup + perf + errors (covers lines 457-489)
  clientRef.recordStartup({ cold_start_ms: 50 });
  clientRef.recordPerfSample('ws_connect_ms', 30);
  clientRef.recordError({ category: 'js_uncaught', code: 'E_PAUSE' });
  await clientRef.persistQueueOnPause();
  assert.equal(adapter.queue.length, 3);

  // Resume item missing kind (defaults to 'periodic') + consent revoked mid-post
  adapter.queue = [{ queuedAtMs: nowMs, payload: { schema_version: 1, anon_id: '44444444-4444-4444-8444-444444444444', entity_type: 'client', platform: 'desktop_mac', arch: 'unknown', os_major: '', app_version: '0.1.4', capability_flags: { jsHeap: false, longTask: false, processRss: true, nativeCrashMarker: false, granularSocketErrors: false } } }];
  consentToRevokeOnPost = true;
  await clientRef.flushOnResume();
  assert.equal(adapter.queue.length, 0);

  // While declined: persistQueueOnPause, flushOnResume, flushErrors, maybeFlushPeriodic, recordError all no-op
  await clientRef.persistQueueOnPause();
  await clientRef.flushOnResume();
  await clientRef.flushErrors();
  assert.equal(await clientRef.maybeFlushPeriodic(true), false);
  assert.equal(clientRef.recordError({ category: 'js_uncaught', code: 'E_NOOP' }), false);

  // Re-accept and test fetch throw fallback to offline queue + empty controlPlaneUrl
  await clientRef.setConsent('accepted');
  shouldThrowFetch = true;
  clientRef.recordPerfSample('ws_connect_ms', 40);
  assert.equal(await clientRef.maybeFlushPeriodic(true), false);
  assert.equal(adapter.queue.length, 1);

  // Test persistQueueOnPause when consent revoked during loadPendingQueue (line 466) and right before savePendingQueue (line 490)
  consentToRevokeOnLoad = true;
  await clientRef.persistQueueOnPause();

  await clientRef.setConsent('accepted');
  let revokeOnNextNow = false;
  const raceAdapter = {
    state: {
      anonInstallId: '99999999-9999-4999-8999-999999999999',
      consent: 'accepted',
      consentSchemaVersion: 1,
      updatedAtMs: nowMs,
    },
    queue: [],
    async loadState() {
      return this.state;
    },
    async saveState(s) {
      this.state = s;
    },
    async loadPendingQueue() {
      return [...this.queue];
    },
    async savePendingQueue(q) {
      this.queue = [...q];
    },
  };
  let raceClient;
  let nowCallBehavior = 'normal';
  raceClient = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'desktop_win',
    appVersion: '0.1.4',
    adapter: raceAdapter,
    now: () => {
      if (nowCallBehavior === 'revokeOnce') {
        nowCallBehavior = 'normal';
        void raceClient.setConsent('declined');
      }
      return nowMs;
    },
    fetchImpl: async () => ({ ok: false, status: 202 }),
  });
  await raceClient.init();
  // Revoke right before savePendingQueue in persistQueueOnPause (line 490)
  nowCallBehavior = 'revokeOnce';
  await raceClient.persistQueueOnPause();

  // Revoke inside recordSentSummary on item 0 of 2 -> hits line 506 before item 1!
  await raceClient.setConsent('accepted');
  const dummyPayload = {
    schema_version: 1,
    anon_id: '99999999-9999-4999-8999-999999999999',
    entity_type: 'client',
    platform: 'desktop_win',
    arch: 'unknown',
    os_major: '',
    app_version: '0.1.4',
    capability_flags: { jsHeap: false, longTask: false, processRss: true, nativeCrashMarker: false, granularSocketErrors: false },
  };
  raceAdapter.queue = [
    { queuedAtMs: nowMs, kind: 'startup', payload: dummyPayload },
    { queuedAtMs: nowMs, kind: 'periodic', payload: dummyPayload },
  ];
  nowCallBehavior = 'revokeOnce';
  await raceClient.flushOnResume();

  // Revoke inside recordSentSummary on last item -> hits line 521 after loop!
  await raceClient.setConsent('accepted');
  raceAdapter.queue = [{ queuedAtMs: nowMs, kind: 'startup', payload: dummyPayload }];
  nowCallBehavior = 'revokeOnce';
  await raceClient.flushOnResume();

  // Revoke inside sendOrQueue's loadPendingQueue (line 562)
  let failFetchClient;
  const failAdapter = {
    state: {
      anonInstallId: '99999999-9999-4999-8999-999999999999',
      consent: 'accepted',
      consentSchemaVersion: 1,
      updatedAtMs: nowMs,
    },
    queue: [],
    async loadState() {
      return this.state;
    },
    async saveState(s) {
      this.state = s;
    },
    async loadPendingQueue() {
      if (failFetchClient?.isConsented()) {
        void failFetchClient.setConsent('declined');
      }
      return [];
    },
    async savePendingQueue(q) {
      this.queue = [...q];
    },
  };
  failFetchClient = new TelemetryClient({
    controlPlaneUrl: '',
    platform: 'desktop_win',
    appVersion: '0.1.4',
    adapter: failAdapter,
    now: () => nowMs,
  });
  await failFetchClient.init();
  await failFetchClient.setConsent('accepted');
  failFetchClient.recordPerfSample('ws_connect_ms', 12);
  assert.equal(await failFetchClient.maybeFlushPeriodic(true), false);
  failFetchClient.dispose();
  raceClient.dispose();

  // Re-accept and test flushOnResume when item has no kind and succeeds
  await clientRef.setConsent('accepted');
  shouldThrowFetch = false;
  adapter.queue = [{ queuedAtMs: nowMs, payload: { schema_version: 1, anon_id: '44444444-4444-4444-8444-444444444444', entity_type: 'client', platform: 'desktop_mac', arch: 'unknown', os_major: '', app_version: '0.1.4', capability_flags: { jsHeap: false, longTask: false, processRss: true, nativeCrashMarker: false, granularSocketErrors: false } } }];
  await clientRef.flushOnResume();
  assert.equal(clientRef.getRecentSentSummaries().at(-1)?.kind, 'periodic');

  // Empty controlPlaneUrl -> postPayload returns false -> sendOrQueue queues
  const noUrlClient = new TelemetryClient({
    controlPlaneUrl: '',
    platform: 'web',
    appVersion: '0.1.4',
    adapter: createMemoryAdapter({
      anonInstallId: '55555555-5555-4555-8555-555555555555',
      consent: 'accepted',
      consentSchemaVersion: 1,
      updatedAtMs: nowMs,
    }),
    now: () => nowMs,
  });
  await noUrlClient.init();
  noUrlClient.recordPerfSample('ws_connect_ms', 25);
  assert.equal(await noUrlClient.maybeFlushPeriodic(true), false);
  noUrlClient.dispose();
  clientRef.dispose();
});
