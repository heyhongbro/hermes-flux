import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSanitizedDiagnosticBundle,
  buildTelemetrySamplePayload,
  classifyPrePopSocketError,
  computeErrorFingerprint,
  generateUuidV4,
  scrubStackFile,
  scrubStackTrace,
  scrubTextTokens,
  sha256Hex,
  TelemetryClient,
} from '../../dist/index.js';

function createMemoryAdapter(initialState = null) {
  let state = initialState;
  let queue = [];
  let crashMarker = null;
  let crashConsumedCount = 0;
  return {
    get rawState() {
      return state;
    },
    get crashConsumedCount() {
      return crashConsumedCount;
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
      crashConsumedCount += 1;
      const m = crashMarker;
      crashMarker = null;
      return m;
    },
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test('TTT-L1-01: Scrubber removes PII paths, URLs, emails, IPs, and >=24-char tokens', () => {
  assert.equal(
    sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.match(generateUuidV4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  const dirtyText = [
    'Failed for alice.smith@example.com',
    'at https://secret.example.org/v1/auth?code=supersecret123',
    'from C:\\Users\\Alice\\hermes\\token.json',
    'or /Users/bob/Library/Application Support/key',
    'ip 192.168.10.42',
    'token sk-live-AbCdEfGhIjKlMnOpQrStUvWxYz1234',
  ].join(' ');
  const cleanText = scrubTextTokens(dirtyText);
  assert.equal(cleanText.includes('alice.smith@example.com'), false);
  assert.equal(cleanText.includes('secret.example.org'), false);
  assert.equal(cleanText.includes('Alice'), false);
  assert.equal(cleanText.includes('bob'), false);
  assert.equal(cleanText.includes('192.168.10.42'), false);
  assert.equal(cleanText.includes('sk-live-'), false);

  assert.equal(scrubStackFile('file:///C:/Users/Alice/app/dist/tunnelManager.js?v=1'), 'dist/tunnelManager.js');
  assert.equal(scrubStackFile('/Users/bob/dev/hermes-flux/src/relay/client.ts'), 'relay/client.ts');

  const frames = scrubStackTrace(
    'Error: secret prompt sk-live-AbCdEfGhIjKlMnOpQrStUvWxYz1234\n    at connect (file:///C:/Users/Alice/hermes/relay/tunnelManager.js:142:18)\n    at run (/Users/bob/app/index.js:10:2)',
  );
  assert.equal(frames.length, 2);
  assert.equal(frames[0].file, 'relay/tunnelManager.js');
  assert.equal(frames[0].line, 142);
  assert.equal(JSON.stringify(frames).includes('Alice'), false);
  assert.equal(JSON.stringify(frames).includes('bob'), false);
  assert.equal(JSON.stringify(frames).includes('sk-live-'), false);

  const fp1 = computeErrorFingerprint('js_uncaught', 'E1', frames);
  const fp2 = computeErrorFingerprint('js_uncaught', 'E1', frames);
  assert.equal(fp1, fp2);
  assert.equal(fp1.length, 64);
});

test('TTT-L1-02: Consent gate, zero-packet guarantee, schema re-prompt, decline wipe, and resetAnonId', async () => {
  let nowMs = 1_750_000_000_000;
  const sentRequests = [];
  const adapter = createMemoryAdapter({
    anonInstallId: generateUuidV4(),
    consent: 'accepted',
    consentSchemaVersion: 0,
    updatedAtMs: nowMs - 10_000,
  });
  adapter.setCrashMarker({
    category: 'electron_main_crash',
    code: 'MAIN_CRASH',
    stack: [{ file: 'main/index.js', line: 12, col: 1 }],
  });

  const client = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'desktop_win',
    arch: 'x64',
    osMajor: 'Windows 11',
    appVersion: '0.1.4',
    adapter,
    now: () => nowMs,
    startupDelayMs: 0,
    errorDebounceMs: 0,
    fetchImpl: async (url, init) => {
      sentRequests.push({ url, init, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    },
  });

  await client.init();
  // Schema v0 forces re-prompt and treats user as not consented until re-accepted
  assert.equal(client.needsConsentPrompt(), true);
  assert.equal(client.isConsented(), false);
  assert.equal(sentRequests.length, 0);

  client.recordStartup({ cold_start_ms: 400 });
  client.recordPerfSample('first_render_ms', 150);
  client.recordError({ category: 'js_uncaught', code: 'E1', rawStack: 'at foo (/Users/alice/a.js:1:1)' });
  await client.maybeFlushPeriodic(true);
  assert.equal(sentRequests.length, 0);

  // Declining wipes pending queue AND consumes stale crash marker without emitting packets
  adapter.setQueue([
    {
      queuedAtMs: nowMs,
      kind: 'periodic',
      payload: buildTelemetrySamplePayload({ appVersion: '0.1.4', platform: 'desktop_win' }),
    },
  ]);
  await client.setConsent('declined');
  assert.equal(client.needsConsentPrompt(), false);
  assert.equal(client.isConsented(), false);
  assert.equal(sentRequests.length, 0);
  assert.equal((await adapter.loadPendingQueue()).length, 0);
  assert.ok(adapter.crashConsumedCount >= 1);

  // resetAnonId while declined rotates UUID without network traffic
  const oldId = client.getState().anonInstallId;
  const newId = await client.resetAnonId();
  assert.notEqual(newId, oldId);
  assert.equal(client.getState().consent, 'declined');
  assert.equal(sentRequests.length, 0);

  client.dispose();
});

test('TTT-L1-03: Payload red lines, omit credentials, gateway_version update, and null metric omission', async () => {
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
  await client.setConsent('accepted');
  client.setGatewayVersion('2026.12.1');
  client.recordStartup({ cold_start_ms: 350, first_render_ms: null, cache_hydrate_ms: 42 });
  await flushMicrotasks();

  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].init.credentials, 'omit');
  assert.equal(sentRequests[0].body.schema_version, 1);
  assert.equal(sentRequests[0].body.gateway_version, '2026.12.1');
  assert.equal(sentRequests[0].body.startup.cold_start_ms, 350);
  assert.equal('first_render_ms' in sentRequests[0].body.startup, false);
  const serialized = JSON.stringify(sentRequests[0].body);
  for (const forbidden of ['"message"', '"rawStack"', '"ip"', '"token"', '"email"']) {
    assert.equal(serialized.includes(forbidden), false);
  }

  client.recordPerfSample('js_heap_mb', null);
  client.recordPerfSample('first_render_ms', 120);
  assert.equal(await client.maybeFlushPeriodic(false), false);
  nowMs += 15 * 60_000 + 1;
  assert.equal(await client.maybeFlushPeriodic(false), true);
  assert.equal(sentRequests.length, 2);
  assert.equal(sentRequests[1].body.perf.length, 1);
  assert.equal(sentRequests[1].body.perf[0].metric, 'first_render_ms');

  nowMs += 20 * 60_000;
  assert.equal(await client.maybeFlushPeriodic(false), false);
  assert.equal(sentRequests.length, 2);

  client.dispose();
});

test('TTT-L1-04: Offline queue cap 5, 24h TTL eviction, partial resume, and kind preservation', async () => {
  let nowMs = 1_750_000_000_000;
  const adapter = createMemoryAdapter();
  let failNext = true;
  const sentRequests = [];

  const client = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'android',
    arch: 'arm64',
    osMajor: 'Android 14',
    appVersion: '0.1.4',
    adapter,
    now: () => nowMs,
    startupDelayMs: 0,
    errorDebounceMs: 0,
    fetchImpl: async (url, init) => {
      if (failNext) {
        return new Response('busy', { status: 503 });
      }
      sentRequests.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    },
  });

  await client.init();
  await client.setConsent('accepted');

  // Seed 1 expired batch (>24h) + 6 fresh batches on failed sends -> cap at 5
  adapter.setQueue([
    {
      queuedAtMs: nowMs - 25 * 60 * 60_000,
      kind: 'startup',
      payload: buildTelemetrySamplePayload({ appVersion: '0.1.4', platform: 'android' }),
    },
  ]);

  client.recordStartup({ cold_start_ms: 500 });
  await flushMicrotasks();

  for (let i = 0; i < 6; i++) {
    client.recordPerfSample('first_render_ms', 100 + i);
    await client.maybeFlushPeriodic(true);
  }
  const queued = await adapter.loadPendingQueue();
  assert.equal(queued.length, 5);
  assert.equal(queued.every((q) => q.queuedAtMs >= nowMs - 24 * 60 * 60_000), true);

  // Partial failure mid-resume preserves remaining batches
  let callCount = 0;
  failNext = false;
  const partialClient = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'android',
    arch: 'arm64',
    osMajor: 'Android 14',
    appVersion: '0.1.4',
    adapter,
    now: () => nowMs,
    startupDelayMs: 0,
    errorDebounceMs: 0,
    fetchImpl: async () => {
      callCount += 1;
      if (callCount > 2) return new Response('err', { status: 500 });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    },
  });
  await partialClient.init();
  // init() automatically calls flushOnResume(), which sends 2 OK then stops on the 3rd (500)
  assert.equal(callCount, 3);
  assert.equal((await adapter.loadPendingQueue()).length, 3);

  // Successful resume preserves kind in sent summaries
  client.recordPerfSample('cache_hydrate_ms', 55);
  await client.persistQueueOnPause();
  await client.flushOnResume();
  assert.equal((await adapter.loadPendingQueue()).length, 0);
  const kinds = client.getRecentSentSummaries().map((s) => s.kind);
  assert.equal(kinds.includes('periodic'), true);

  client.dispose();
  partialClient.dispose();
});

test('TTT-L1-05: Immediate crash marker flush on init, 5-min error dedup, and sanitized diagnostic bundle', async () => {
  const nowMs = 1_750_000_000_000;
  const sentRequests = [];
  const adapter = createMemoryAdapter({
    anonInstallId: generateUuidV4(),
    consent: 'accepted',
    consentSchemaVersion: 1,
    updatedAtMs: nowMs - 5000,
  });
  adapter.setCrashMarker({
    category: 'electron_main_crash',
    code: 'UNCAUGHT_EXCEPTION',
    stack: [{ file: 'main/index.js', line: 77, col: 3 }],
  });

  const client = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'desktop_win',
    arch: 'x64',
    osMajor: 'Windows 11',
    appVersion: '0.1.4',
    adapter,
    now: () => nowMs,
    startupDelayMs: 0,
    errorDebounceMs: 0,
    fetchImpl: async (url, init) => {
      sentRequests.push(JSON.parse(String(init?.body || '{}')));
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    },
  });

  await client.init();
  assert.equal(sentRequests.length, 1);
  assert.equal(sentRequests[0].errors[0].category, 'electron_main_crash');
  assert.equal(sentRequests[0].errors[0].code, 'UNCAUGHT_EXCEPTION');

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
  await flushMicrotasks();
  assert.equal(sentRequests.length, 2);
  assert.equal('message' in sentRequests[1].errors[0], false);

  const sample = buildTelemetrySamplePayload({ appVersion: '0.1.4', platform: 'desktop_win' });
  assert.equal(sample.schema_version, 1);
  const bundle = buildSanitizedDiagnosticBundle({
    appVersion: '0.1.4',
    platform: 'desktop_win',
    recentTelemetry: client.getRecentSentSummaries(),
    recentErrors: [
      {
        ts: nowMs,
        category: 'js_uncaught',
        code: 'E1',
        message: 'User C:\\Users\\Alice\\secret.txt failed at https://foo.bar/a?token=abc',
      },
    ],
  });
  assert.equal(JSON.stringify(bundle).includes('Alice'), false);
  assert.equal(JSON.stringify(bundle).includes('foo.bar'), false);

  client.dispose();
});

test('TTT-L1-06: Pre-POP socket classifier distinguishes native DNS/TLS/timeout vs opaque errors', () => {
  assert.equal(classifyPrePopSocketError(new Error('opaque websocket error'), false), 'ws_connect_failed_opaque');
  assert.equal(
    classifyPrePopSocketError(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }), true),
    'dns_resolve_fail',
  );
  assert.equal(
    classifyPrePopSocketError(Object.assign(new Error('EAI_AGAIN'), { code: 'EAI_AGAIN' }), true),
    'dns_resolve_fail',
  );
  assert.equal(
    classifyPrePopSocketError(Object.assign(new Error('cert untrusted'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }), true),
    'tls_handshake_fail',
  );
  assert.equal(
    classifyPrePopSocketError(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }), false),
    'ws_connect_timeout',
  );
  assert.equal(
    classifyPrePopSocketError(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }), true),
    'ws_connect_failed_opaque',
  );
});

test('TTT-L1-07: Default 20s startup delay, 15m periodic timer, and pause timer cancellation with mock timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_750_000_000_000 });
  try {
    const adapter = createMemoryAdapter();
    const sentRequests = [];

    const client = new TelemetryClient({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      platform: 'desktop_mac',
      arch: 'arm64',
      osMajor: 'macOS 15',
      appVersion: '0.1.4',
      adapter,
      now: () => Date.now(),
      fetchImpl: async (url, init) => {
        sentRequests.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      },
    });

    await client.init();
    await client.setConsent('accepted');

    client.recordStartup({ cold_start_ms: 410 });
    t.mock.timers.tick(19_999);
    await Promise.resolve();
    assert.equal(sentRequests.length, 0);

    t.mock.timers.tick(2);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(sentRequests.length, 1);
    assert.equal(sentRequests[0].startup.cold_start_ms, 410);

    // Pause before armed startup timer fires cancels network emit and persists queued batch
    client.recordStartup({ cold_start_ms: 420 });
    await client.persistQueueOnPause();
    t.mock.timers.tick(25_000);
    await Promise.resolve();
    assert.equal(sentRequests.length, 1);
    assert.equal((await adapter.loadPendingQueue()).length, 1);

    // Periodic flush after 15m wall clock flushes perf sample without idle chatter later
    await client.flushOnResume();
    const countAfterResume = sentRequests.length;
    client.recordPerfSample('long_task_count', 3);
    assert.equal(await client.maybeFlushPeriodic(false), false);
    t.mock.timers.tick(15 * 60_000 + 10);
    assert.equal(await client.maybeFlushPeriodic(false), true);
    assert.equal(sentRequests.length, countAfterResume + 1);

    t.mock.timers.tick(15 * 60_000 + 10);
    assert.equal(await client.maybeFlushPeriodic(false), false);
    assert.equal(sentRequests.length, countAfterResume + 1);

    client.dispose();
  } finally {
    t.mock.timers.reset();
  }
});

test('TTT-L1-08: Scrubber handles usernames with spaces & iOS JSC stack frames', () => {
  const dirty = 'User C:\\Users\\John Doe\\hermes\\secret.txt and /Users/Jane Smith/app/cfg.json failed';
  const scrubbed = scrubTextTokens(dirty);
  assert.equal(scrubbed.includes('John'), false);
  assert.equal(scrubbed.includes('Doe'), false);
  assert.equal(scrubbed.includes('Jane'), false);
  assert.equal(scrubbed.includes('Smith'), false);

  assert.equal(scrubStackFile('C:\\Users\\John Doe\\hermes\\tunnel.js'), 'hermes/tunnel.js');
  const jscFrames = scrubStackTrace('handleConnect@capacitor://localhost/assets/app.js:42:9\n@https://localhost/index.js:7:3');
  assert.equal(jscFrames.length, 2);
  assert.equal(jscFrames[0].fn, 'handleConnect');
  assert.equal(jscFrames[0].line, 42);
  assert.equal(jscFrames[1].file, '<ORIGIN>/index.js');
});

test('TTT-L1-09: Post-decline queue resurrection race, concurrent pause/resume serialization, NaN schema fail-closed, and syncAnonId', async () => {
  const baseAdapter = createMemoryAdapter({
    anonInstallId: generateUuidV4(),
    consent: 'accepted',
    consentSchemaVersion: Number.NaN,
    updatedAtMs: 1_750_000_000_000,
  });
  const nanClient = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'ios',
    appVersion: '0.1.4',
    adapter: baseAdapter,
  });
  await nanClient.init();
  assert.equal(nanClient.isConsented(), false);
  assert.equal(nanClient.needsConsentPrompt(), true);
  nanClient.dispose();

  // In-flight postPayload fails AFTER user clicks Decline -> queue MUST remain empty
  let releasePost;
  const inFlightGate = new Promise((r) => { releasePost = r; });
  const raceAdapter = createMemoryAdapter({
    anonInstallId: generateUuidV4(),
    consent: 'accepted',
    consentSchemaVersion: 1,
    updatedAtMs: 1_750_000_000_000,
  });
  const raceClient = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'android',
    appVersion: '0.1.4',
    adapter: raceAdapter,
    startupDelayMs: 0,
    fetchImpl: async () => {
      await inFlightGate;
      return new Response('down', { status: 503 });
    },
  });
  await raceClient.init();
  raceClient.recordStartup({ cold_start_ms: 100 });
  const declinePromise = raceClient.setConsent('declined');
  releasePost();
  await declinePromise;
  await flushMicrotasks();
  assert.equal((await raceAdapter.loadPendingQueue()).length, 0);
  raceClient.dispose();

  // Concurrent persistQueueOnPause + concurrent flushOnResume + syncAnonId
  const concAdapter = createMemoryAdapter();
  const posted = [];
  const concClient = new TelemetryClient({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    platform: 'android',
    appVersion: '0.1.4',
    adapter: concAdapter,
    startupDelayMs: 5000,
    fetchImpl: async (_u, init) => {
      posted.push(JSON.parse(String(init?.body || '{}')));
      return new Response('{"ok":true}', { status: 202 });
    },
  });
  await concClient.init();
  await concClient.setConsent('accepted');
  const nextAnon = generateUuidV4();
  concClient.recordStartup({ cold_start_ms: 210 });
  concClient.syncAnonId(nextAnon);

  await Promise.all([concClient.persistQueueOnPause(), concClient.persistQueueOnPause()]);
  const savedAfterPause = await concAdapter.loadPendingQueue();
  assert.equal(savedAfterPause.length, 1);
  assert.equal(savedAfterPause[0].payload.anon_id, nextAnon);

  await Promise.all([concClient.flushOnResume(), concClient.flushOnResume()]);
  assert.equal(posted.length, 1);
  assert.equal((await concAdapter.loadPendingQueue()).length, 0);
  concClient.dispose();
});
