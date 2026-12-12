import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSanitizedDiagnosticBundle,
  buildTelemetrySamplePayload,
  classifyPrePopSocketError,
  scrubStackFile,
  scrubStackTrace,
  sha256Hex,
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
    setCrashMarker(m) {
      crashMarker = m;
    },
    async loadState() {
      return state;
    },
    async saveState(s) {
      state = s;
    },
    async loadPendingQueue() {
      return queue;
    },
    async savePendingQueue(q) {
      queue = q;
    },
    async consumeCrashMarker() {
      const m = crashMarker;
      crashMarker = null;
      return m;
    },
  };
}

test('Telemetry scrubber & Pre-POP socket classifier', () => {
  // Known SHA-256 vector
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );

  assert.equal(scrubStackFile('file:///C:/Users/Alice/app/dist/tunnelManager.js?v=1'), 'dist/tunnelManager.js');
  assert.equal(scrubStackFile('/Users/bob/dev/hermes-flux/src/relay/client.ts'), 'relay/client.ts');

  const frames = scrubStackTrace(
    'Error: secret prompt\n    at connect (file:///C:/Users/Alice/hermes/relay/tunnelManager.js:142:18)\n    at run (/Users/bob/app/index.js:10:2)',
  );
  assert.equal(frames.length, 2);
  assert.equal(frames[0].file, 'relay/tunnelManager.js');
  assert.equal(frames[0].line, 142);
  assert.equal(JSON.stringify(frames).includes('Alice'), false);
  assert.equal(JSON.stringify(frames).includes('bob'), false);

  // Web/Mobile opaque vs native socket classification
  assert.equal(classifyPrePopSocketError(new Error('opaque websocket error'), false), 'ws_connect_failed_opaque');
  assert.equal(classifyPrePopSocketError(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }), true), 'dns_resolve_fail');
  assert.equal(classifyPrePopSocketError(Object.assign(new Error('cert untrusted'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), true), 'tls_handshake_fail');
  assert.equal(classifyPrePopSocketError(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }), false), 'ws_connect_timeout');
});

test('TelemetryClient: consent gate, zero-packet decline, 5-min error dedup, wall-clock periodic flush, and mobile pause/resume', async () => {
  let nowMs = 1_750_000_000_000;
  const sentRequests = [];
  const adapter = createMemoryAdapter();

  const client = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'ios',
    arch: 'arm64',
    osMajor: 'iOS 18',
    appVersion: '1.4.0',
    buildId: 'deadbeef',
    adapter,
    now: () => nowMs,
    startupDelayMs: 0,
    errorDebounceMs: 0,
    periodicIntervalMs: 15 * 60_000,
    fetchImpl: async (url, init) => {
      sentRequests.push({ url, init, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    },
  });

  await client.init();
  assert.equal(client.needsConsentPrompt(), true);
  assert.equal(client.isConsented(), false);

  // Unconsented: emits ZERO packets and ignores perf/errors
  client.recordStartup({ cold_start_ms: 400 });
  client.recordPerfSample('first_render_ms', 150);
  client.recordError({ category: 'js_uncaught', code: 'E1', rawStack: 'at foo (/Users/alice/a.js:1:1)' });
  await client.maybeFlushPeriodic(true);
  assert.equal(sentRequests.length, 0);

  // Decline also emits ZERO packets
  await client.setConsent('declined');
  assert.equal(client.needsConsentPrompt(), false);
  assert.equal(sentRequests.length, 0);

  // Opt-in in Settings enables startup/perf/errors without error.message
  await client.setConsent('accepted');
  assert.equal(client.isConsented(), true);

  client.recordStartup({ cold_start_ms: 350, first_render_ms: null, cache_hydrate_ms: 42 });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].init.credentials, 'omit');
  assert.equal(sentRequests[0].body.startup.cold_start_ms, 350);
  assert.equal('first_render_ms' in sentRequests[0].body.startup, false);

  // Capability-gated null ignored, valid values batched by 15-min wall clock
  client.recordPerfSample('js_heap_mb', null);
  client.recordPerfSample('first_render_ms', 120);
  assert.equal(await client.maybeFlushPeriodic(false), false); // < 15 min
  nowMs += 15 * 60_000 + 1;
  assert.equal(await client.maybeFlushPeriodic(false), true);
  assert.equal(sentRequests.length, 2);
  assert.equal(sentRequests[1].body.perf.length, 1);
  assert.equal(sentRequests[1].body.perf[0].metric, 'first_render_ms');

  // Idle period emits nothing
  nowMs += 20 * 60_000;
  assert.equal(await client.maybeFlushPeriodic(false), false);
  assert.equal(sentRequests.length, 2);

  // Error 5-min dedup & NO message field
  const recorded1 = client.recordError({
    category: 'ws_connect_failed_opaque',
    code: 'WS_1006',
    rawStack: 'Error: leak\n at connect (/Users/bob/app/tunnel.js:12:5)',
  });
  const recorded2 = client.recordError({
    category: 'ws_connect_failed_opaque',
    code: 'WS_1006',
    rawStack: 'Error: leak\n at connect (/Users/bob/app/tunnel.js:12:5)',
  });
  assert.equal(recorded1, true);
  assert.equal(recorded2, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sentRequests.length, 3);
  assert.equal('message' in sentRequests[2].body.errors[0], false);

  // Pause persists without network, Resume flushes
  client.recordPerfSample('cache_hydrate_ms', 55);
  await client.persistQueueOnPause();
  assert.equal(sentRequests.length, 3);
  assert.equal((await adapter.loadPendingQueue()).length, 1);
  await client.flushOnResume();
  assert.equal(sentRequests.length, 4);
  assert.equal((await adapter.loadPendingQueue()).length, 0);

  // Sample payload & manual sanitized diagnostic bundle
  const sample = buildTelemetrySamplePayload({ appVersion: '1.4.0', platform: 'ios' });
  assert.equal(sample.schema_version, 1);
  const bundle = buildSanitizedDiagnosticBundle({
    appVersion: '1.4.0',
    platform: 'ios',
    recentTelemetry: client.getRecentSentSummaries(),
    recentErrors: [{ ts: nowMs, category: 'js_uncaught', code: 'E1', message: 'User C:\\Users\\Alice\\secret.txt failed at https://foo.bar/a?token=abc' }],
  });
  assert.equal(JSON.stringify(bundle).includes('Alice'), false);
  assert.equal(JSON.stringify(bundle).includes('foo.bar'), false);

  client.dispose();
});
