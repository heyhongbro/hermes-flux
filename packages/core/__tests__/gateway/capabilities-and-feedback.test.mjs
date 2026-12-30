/**
 * Subtask 1B: Multi-Gateway Capability Negotiation, Invalidation, Write Fences,
 * Loopback WS Handshake Rejection (HTTP 403 / CloseEvent 1006) 3-Way Routing,
 * Unified 4-Way Capability Feedback, and EventReducer Additive Resilience Tests.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../dist/index.js';

function createFakeSocketHarness() {
  const created = [];
  const socketFactory = (url) => {
    const sent = [];
    const sock = {
      url,
      readyState: 0,
      sent,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(data) {
        sent.push(JSON.parse(data));
      },
      close(code = 1000, reason = '') {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      emitOpen() {
        this.readyState = 1;
        this.onopen?.();
      },
      emitMessage(frame) {
        this.onmessage?.({ data: JSON.stringify(frame) });
      },
      emitClose(code, reason = '') {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    created.push(sock);
    return sock;
  };
  return { created, socketFactory };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

test('GatewayCapabilityStore: empirical 3-version matrix (v0.22.5, v1.0.7, v1.1.2) and reply_surface guard', () => {
  assert.equal(typeof core.createGatewayCapabilityStore, 'function');
  const store = core.createGatewayCapabilityStore();

  // v0.22.5: verified /api/status lacks fs_rename & config_unset -> legacy; client.hello -32601 -> unsupported
  store.applyStatusSnapshot('gw-0225', {
    rawVersion: '0.22.5',
    versionSource: 'status',
    installId: 'inst-0225',
    authRequired: true,
    verified: true,
    transportKind: 'direct-remote',
    clientInstanceId: 'cli-1',
    socketGeneration: 1,
    profile: 'default',
  });
  store.applyGatewayReady('gw-0225', {
    changeEvents: true,
    heartbeat: true,
    replayEpoch: 'ep-0225',
    sessionAuthority: false,
    resumedHandshake: null,
    replayPaging: false,
    replySurface: false,
    hudOrigin: false,
    automaticTurns: false,
  });
  const fence0225 = store.captureWriteFence('gw-0225', 'default');
  assert.equal(
    store.recordProbeResult(fence0225, {
      capability: 'foldedHello',
      ok: false,
      error: { rpcCode: -32601, message: 'unknown method: client.hello' },
    }),
    true,
  );
  const p0225 = store.getProfile('gw-0225');
  assert.equal(p0225.rawVersion, '0.22.5');
  assert.equal(p0225.transport.inlineHeartbeat, true);
  assert.equal(p0225.transport.changeEvents, true);
  assert.equal(p0225.transport.foldedHello, 'unsupported');
  assert.equal(p0225.transport.replayPaging, false);
  assert.equal(p0225.byProfile.default.fsRename, 'legacy');
  assert.equal(p0225.byProfile.default.configUnsetPaths, null);
  assert.equal(p0225.rpcFields.promptSubmitReplyTo, 'unsupported');
  assert.equal(p0225.rpcFields.promptReplaceQueuedReplyTo, 'unsupported');

  // v1.0.7: unauthenticated probe MUST stay unknown (never legacy); authenticated adds fs_rename & config_unset;
  // gateway.ready has reply_surface: true, MUST NEVER unlock reply_to!
  store.applyStatusSnapshot('gw-107', {
    rawVersion: '1.0.7',
    versionSource: 'status',
    authRequired: true,
    verified: false,
    transportKind: 'direct-remote',
    clientInstanceId: 'cli-2',
    socketGeneration: 1,
    profile: 'default',
  });
  assert.equal(store.getProfileCapabilities('gw-107', 'default').fsRename, 'unknown');

  store.applyStatusSnapshot('gw-107', {
    rawVersion: '1.0.7',
    versionSource: 'status',
    installId: 'inst-107',
    authRequired: true,
    verified: true,
    fsRename: true,
    configUnset: ['personalities', 'agent.personalities'],
    transportKind: 'direct-remote',
    clientInstanceId: 'cli-2',
    socketGeneration: 1,
    profile: 'default',
  });
  store.applyGatewayReady('gw-107', {
    changeEvents: true,
    heartbeat: true,
    replayEpoch: 'ep-107',
    sessionAuthority: true,
    resumedHandshake: true,
    replayPaging: false,
    replySurface: true,
    hudOrigin: false,
    automaticTurns: false,
  });
  const p107 = store.getProfile('gw-107');
  assert.equal(p107.transport.foldedHello, 'supported');
  assert.equal(p107.transport.replySurface, true);
  assert.equal(p107.transport.replayPaging, false);
  assert.equal(p107.byProfile.default.fsRename, 'supported');
  assert.deepEqual(p107.byProfile.default.configUnsetPaths, ['personalities', 'agent.personalities']);
  assert.equal(
    p107.rpcFields.promptSubmitReplyTo,
    'unsupported',
    'v1.0.7 reply_surface=true must NEVER enable prompt.submit.reply_to',
  );
  assert.equal(
    p107.rpcFields.promptReplaceQueuedReplyTo,
    'unsupported',
    'v1.0.7 reply_surface=true must NEVER enable prompt.replace_queued.reply_to',
  );

  // v1.1.2: adds hud_origin, replay_paging, profile_import, and supports reply_to
  store.applyStatusSnapshot('gw-112', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-112',
    authRequired: true,
    verified: true,
    fsRename: true,
    configUnset: ['personalities'],
    profileImport: true,
    transportKind: 'direct-remote',
    clientInstanceId: 'cli-3',
    socketGeneration: 1,
    profile: 'default',
  });
  store.applyGatewayReady('gw-112', {
    changeEvents: true,
    heartbeat: true,
    replayEpoch: 'ep-112',
    sessionAuthority: true,
    resumedHandshake: true,
    replayPaging: true,
    replySurface: true,
    hudOrigin: true,
    automaticTurns: true,
  });
  const p112 = store.getProfile('gw-112');
  assert.equal(p112.transport.hudOrigin, true);
  assert.equal(p112.transport.replayPaging, true);
  assert.equal(p112.transport.automaticTurns, true);
  assert.equal(p112.features.profileImport, 'supported');
  assert.equal(p112.rpcFields.promptSubmitReplyTo, 'supported');
  assert.equal(p112.rpcFields.promptReplaceQueuedReplyTo, 'supported');
  assert.equal(p112.rpcFields.promptSubmitAutomatic, true);

  // Profile-scoped isolation on same gateway (default=supported, ssh=pending, docker=denied)
  store.applyStatusSnapshot('gw-112', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-112',
    authRequired: true,
    verified: true,
    fsRenamePending: true,
    transportKind: 'direct-remote',
    clientInstanceId: 'cli-3',
    socketGeneration: 1,
    profile: 'ssh-worker',
  });
  store.applyStatusSnapshot('gw-112', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-112',
    authRequired: true,
    verified: true,
    fsRename: false,
    transportKind: 'direct-remote',
    clientInstanceId: 'cli-3',
    socketGeneration: 1,
    profile: 'docker-worker',
  });
  assert.equal(store.getProfileCapabilities('gw-112', 'default').fsRename, 'supported');
  assert.equal(store.getProfileCapabilities('gw-112', 'ssh-worker').fsRename, 'pending');
  assert.equal(store.getProfileCapabilities('gw-112', 'docker-worker').fsRename, 'denied');
});

test('GatewayCapabilityStore: unified cache invalidation (downgrade/restart/reconnect/installId/transport/epoch) and async write fence', () => {
  const store = core.createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-1', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-A',
    authRequired: true,
    verified: true,
    fsRename: true,
    configUnset: ['personalities'],
    transportKind: 'direct-remote',
    clientInstanceId: 'c1',
    socketGeneration: 2,
    profile: 'default',
  });
  store.applyGatewayReady('gw-1', {
    changeEvents: true,
    heartbeat: true,
    replayEpoch: 'epoch-1',
    sessionAuthority: true,
    resumedHandshake: true,
    replayPaging: true,
  });

  const fenceGen2 = store.captureWriteFence('gw-1', 'default');
  assert.equal(
    store.recordProbeResult(fenceGen2, {
      capability: 'pendingMemoryReview',
      ok: false,
      error: { status: 404, isCollectionRoute: true, message: 'No such API endpoint' },
    }),
    true,
  );
  assert.equal(store.getProfile('gw-1').features.pendingMemoryReview, 'unsupported');
  assert.ok(store.getProfile('gw-1').negativeCache.pendingMemoryReview);

  // 1. Version downgrade (1.1.2 -> 1.0.7) immediately clears BOTH positive and negative caches
  store.applyStatusSnapshot('gw-1', {
    rawVersion: '1.0.7',
    versionSource: 'status',
    installId: 'inst-A',
    authRequired: true,
    verified: true,
    fsRename: true,
    transportKind: 'direct-remote',
    clientInstanceId: 'c1',
    socketGeneration: 2,
    profile: 'default',
  });
  const afterDowngrade = store.getProfile('gw-1');
  assert.equal(afterDowngrade.features.pendingMemoryReview, 'unknown');
  assert.deepEqual(afterDowngrade.negativeCache, {});
  assert.equal(afterDowngrade.transport.replayPaging, false);

  // 2. Stale async write fence dropped after socketGeneration / transport / replayEpoch changes
  const fenceBeforeSwitch = store.captureWriteFence('gw-1', 'default');
  store.applyStatusSnapshot('gw-1', {
    rawVersion: '1.0.7',
    versionSource: 'status',
    installId: 'inst-A',
    authRequired: true,
    verified: true,
    transportKind: 'relay',
    clientInstanceId: 'c1',
    socketGeneration: 3,
    profile: 'default',
  });
  assert.equal(store.isFenceValid(fenceBeforeSwitch), false);
  assert.equal(
    store.recordProbeResult(fenceBeforeSwitch, {
      capability: 'fileVersionRollback',
      ok: true,
    }),
    false,
    'stale async probe response must be dropped',
  );
  assert.equal(store.getProfile('gw-1').features.fileVersionRollback, 'unknown');
  assert.equal(store.getProfile('gw-1').transport.relayAllowsNativeAuth, false);
  assert.equal(store.getProfile('gw-1').transport.relayAllowsPluginWs, false);

  // 3. Gateway restart, install_id change, replay_epoch change, WS reconnect all clear caches
  const fenceRelay = store.captureWriteFence('gw-1', 'default');
  store.recordProbeResult(fenceRelay, { capability: 'providerAuthHealth', ok: true });
  store.recordProbeResult(fenceRelay, {
    capability: 'safePausedCronDraft',
    ok: false,
    error: { status: 405, isCollectionRoute: true },
  });
  assert.equal(store.getProfile('gw-1').features.providerAuthHealth, 'supported');
  assert.equal(store.getProfile('gw-1').features.safePausedCronDraft, 'unsupported');

  store.recordGatewayRestartCompleted('gw-1');
  assert.equal(store.getProfile('gw-1').features.providerAuthHealth, 'unknown');
  assert.equal(store.getProfile('gw-1').features.safePausedCronDraft, 'unknown');
  assert.deepEqual(store.getProfile('gw-1').negativeCache, {});

  // install_id change invalidates
  const fAfterRestart = store.captureWriteFence('gw-1', 'default');
  store.recordProbeResult(fAfterRestart, { capability: 'providerAuthHealth', ok: true });
  store.applyStatusSnapshot('gw-1', {
    rawVersion: '1.0.7',
    versionSource: 'status',
    installId: 'inst-B',
    authRequired: true,
    verified: true,
    transportKind: 'relay',
    clientInstanceId: 'c1',
    socketGeneration: 3,
    profile: 'default',
  });
  assert.equal(store.getProfile('gw-1').features.providerAuthHealth, 'unknown');

  // replay_epoch change invalidates
  store.applyGatewayReady('gw-1', { replayEpoch: 'ep-A', sessionAuthority: true, heartbeat: true, changeEvents: true });
  const fEpA = store.captureWriteFence('gw-1', 'default');
  store.recordProbeResult(fEpA, { capability: 'providerAuthHealth', ok: true });
  store.applyGatewayReady('gw-1', { replayEpoch: 'ep-B', sessionAuthority: true, heartbeat: true, changeEvents: true });
  assert.equal(store.getProfile('gw-1').features.providerAuthHealth, 'unknown');
});

test('Negative-cache guard & read-only probe guard reject unsafe probes and non-capability errors', () => {
  assert.equal(typeof core.isNegativeCacheEligibleError, 'function');
  assert.equal(typeof core.isReadOnlyProbeMethodAllowed, 'function');

  // MUST NOT write negative cache
  assert.equal(core.isNegativeCacheEligibleError({ status: 404, isCollectionRoute: false }), false);
  assert.equal(core.isNegativeCacheEligibleError({ status: 404, isCollectionRoute: true, resourceNotFound: true }), false);
  assert.equal(core.isNegativeCacheEligibleError({ status: 403, source: 'relay' }), false);
  assert.equal(core.isNegativeCacheEligibleError({ status: 502, source: 'relay', message: 'upstream redirect blocked' }), false);
  assert.equal(core.isNegativeCacheEligibleError({ status: 401 }), false);
  assert.equal(core.isNegativeCacheEligibleError({ status: 403 }), false);
  assert.equal(core.isNegativeCacheEligibleError({ status: 500 }), false);
  assert.equal(core.isNegativeCacheEligibleError({ status: 503 }), false);
  assert.equal(core.isNegativeCacheEligibleError({ timeout: true }), false);
  assert.equal(
    core.isNegativeCacheEligibleError({ rpcCode: 4001, message: 'invalid_params: session_id required', fieldName: 'reply_to' }),
    false,
  );

  // MUST allow negative cache ONLY for confirmed unimplemented endpoint/method/field
  assert.equal(core.isNegativeCacheEligibleError({ status: 404, isCollectionRoute: true }), true);
  assert.equal(core.isNegativeCacheEligibleError({ status: 405, isCollectionRoute: true }), true);
  assert.equal(core.isNegativeCacheEligibleError({ status: 501 }), true);
  assert.equal(core.isNegativeCacheEligibleError({ rpcCode: -32601 }), true);
  assert.equal(
    core.isNegativeCacheEligibleError({
      rpcCode: 4000,
      message: 'Extra inputs are not permitted: reply_to',
      fieldName: 'reply_to',
    }),
    true,
  );
  assert.equal(
    core.isNegativeCacheEligibleError({
      rpcCode: 4001,
      message: 'invalid_params: unknown field "max_bytes"',
      fieldName: 'max_bytes',
    }),
    true,
  );

  // Read-only probe allowlist vs write methods
  assert.equal(core.isReadOnlyProbeMethodAllowed('/api/cron/jobs/paused/00000000-0000-4000-8000-000000000000?profile=default', 'GET'), true);
  assert.equal(core.isReadOnlyProbeMethodAllowed('/api/status', 'HEAD'), true);
  assert.equal(core.isReadOnlyProbeMethodAllowed('/api/fs/rename', 'POST'), false);
  assert.equal(core.isReadOnlyProbeMethodAllowed('/api/skills/toggle', 'PUT'), false);
  assert.equal(core.isReadOnlyProbeMethodAllowed('/api/learning/node', 'DELETE'), false);
  assert.equal(core.isReadOnlyProbeMethodAllowed('provider.auth.status'), true);
  assert.equal(core.isReadOnlyProbeMethodAllowed('rollback.file_history'), true);
  assert.equal(core.isReadOnlyProbeMethodAllowed('approval.save_rule'), false);
  assert.equal(core.isReadOnlyProbeMethodAllowed('rollback.file_restore'), false);
  assert.equal(core.isReadOnlyProbeMethodAllowed('prompt.submit'), false);
  assert.equal(core.isReadOnlyProbeMethodAllowed('shell.exec'), false);

  // Verify Relay policy block never pollutes capability negative cache
  const store = core.createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-r', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    authRequired: true,
    verified: true,
    transportKind: 'relay',
    clientInstanceId: 'cr',
    socketGeneration: 1,
  });
  const fence = store.captureWriteFence('gw-r', 'default');
  store.recordProbeResult(fence, {
    capability: 'pendingMemoryReview',
    ok: false,
    error: { status: 403, source: 'relay', message: 'blocked by relay sidecar' },
  });
  assert.equal(store.getProfile('gw-r').features.pendingMemoryReview, 'unknown');
  assert.deepEqual(store.getProfile('gw-r').negativeCache, {});
});

test('WS handshake rejection (HTTP 403 / CloseEvent 1006 / 4401 / 4403) 3-way routing & GatewayConnectionPool integration', async () => {
  assert.equal(typeof core.classifyWsHandshakeRejection, 'function');
  assert.equal(typeof core.isPotentialWsHandshakeRejection, 'function');

  // Non-handshake cases
  assert.equal(
    core.isPotentialWsHandshakeRejection({
      code: 1006,
      wasConnected: true,
      isRelayRoute: false,
      isLoopbackRoute: true,
    }),
    false,
  );
  assert.equal(
    core.isPotentialWsHandshakeRejection({
      code: 1006,
      wasConnected: false,
      isRelayRoute: true,
      isLoopbackRoute: false,
    }),
    false,
  );

  // Cause 1: Gated ticket expired -> at most 1 retry, then stop and prompt re-login
  const c1First = core.classifyWsHandshakeRejection({
    close: { code: 1006, httpStatus: 403, wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, authRequired: true },
    priorRetryCount: 0,
  });
  assert.equal(c1First.cause, 'gated-ticket-expired');
  assert.equal(c1First.shouldRetryOnce, true);
  assert.equal(c1First.shouldRefreshWsTicket, true);
  assert.equal(c1First.shouldStopAutoReconnect, false);
  assert.equal(c1First.preserveDrafts, true);

  const c1AfterRefresh401 = core.classifyWsHandshakeRejection({
    close: { code: 1006, wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, authRequired: true },
    priorRetryCount: 1,
    ticketRefreshStatus: 401,
  });
  assert.equal(c1AfterRefresh401.cause, 'gated-ticket-expired');
  assert.equal(c1AfterRefresh401.shouldRetryOnce, false);
  assert.equal(c1AfterRefresh401.shouldStopAutoReconnect, true);
  assert.equal(c1AfterRefresh401.shouldPromptReLogin, true);
  assert.equal(c1AfterRefresh401.preserveDrafts, true);

  // Cause 2: Origin rejected -> immediate stop, never prompt for token
  const c2Origin = core.classifyWsHandshakeRejection({
    close: { code: 4403, reason: 'Origin rejected', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, authRequired: true, originRejected: true },
    priorRetryCount: 0,
  });
  assert.equal(c2Origin.cause, 'origin-rejected');
  assert.equal(c2Origin.shouldRetryOnce, false);
  assert.equal(c2Origin.shouldStopAutoReconnect, true);
  assert.equal(c2Origin.shouldPromptReLogin, false);
  assert.equal(c2Origin.shouldPromptLaunchToken, false);
  assert.equal(c2Origin.preserveDrafts, true);

  // Cause 3: Ungated loopback missing launch/session credential -> stop bare loop, no password login, prompt launch token
  const c3Loopback = core.classifyWsHandshakeRejection({
    close: { code: 1006, wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, authRequired: false, privateLaunch: true },
    priorRetryCount: 0,
  });
  assert.equal(c3Loopback.cause, 'loopback-launch-credential-missing');
  assert.equal(c3Loopback.shouldRetryOnce, false);
  assert.equal(c3Loopback.shouldStopAutoReconnect, true);
  assert.equal(c3Loopback.shouldNotSendPasswordLogin, true);
  assert.equal(c3Loopback.shouldPromptLaunchToken, true);
  assert.equal(c3Loopback.preserveDrafts, true);

  // GatewayConnectionPool live integration: ungated loopback 1006 stops reconnect immediately without password login
  const harness = createFakeSocketHarness();
  let authCalls = 0;
  const pool = new core.GatewayConnectionPool({
    socketFactory: harness.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => {
      authCalls += 1;
      return {
        ok: true,
        rawVersion: '1.1.2',
        version: '1.1.2',
        versionSource: 'status',
        authRequired: false,
        statusVerified: false,
        statusExtras: { privateLaunch: true },
      };
    },
    inspectHandshakeRejection: async () => ({
      ok: true,
      authRequired: false,
      privateLaunch: true,
    }),
  });
  pool.addGateway({ id: 'gw-loop', name: 'Local', url: 'http://127.0.0.1:18712' });
  await pool.connectGateway('gw-loop');
  assert.equal(harness.created.length, 1);
  harness.created[0].emitClose(1006, 'HTTP 403');
  await flushMicrotasks();

  const loopSlot = pool.getSlot('gw-loop');
  assert.equal(loopSlot.connected, false);
  assert.equal(loopSlot.phase, 'offline');
  assert.equal(loopSlot.handshakeRejection?.cause, 'loopback-launch-credential-missing');
  assert.equal(loopSlot.handshakeRejection?.shouldNotSendPasswordLogin, true);
  assert.equal(authCalls, 1, 'must not loop authenticateGateway / password-login on ungated loopback rejection');
  pool.disconnectAll();

  // GatewayConnectionPool live integration: gated 1006 refreshes ws-ticket at most once, stops on 401
  const gatedHarness = createFakeSocketHarness();
  let refreshCount = 0;
  const gatedPool = new core.GatewayConnectionPool({
    socketFactory: gatedHarness.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => ({
      ok: true,
      ticket: 't-initial',
      rawVersion: '1.1.2',
      version: '1.1.2',
      versionSource: 'status',
      authRequired: true,
      statusVerified: true,
      installId: 'inst-g',
      statusMetadata: { fsRename: true, configUnset: ['personalities'] },
    }),
    inspectHandshakeRejection: async () => ({
      ok: true,
      authRequired: true,
    }),
    refreshWsTicket: async () => {
      refreshCount += 1;
      return { ok: false, status: 401 };
    },
  });
  gatedPool.addGateway({ id: 'gw-gated', name: 'Gated', url: 'http://127.0.0.1:18712' });
  await gatedPool.connectGateway('gw-gated');
  assert.equal(gatedPool.getCapabilityProfile('gw-gated').byProfile.default.fsRename, 'supported');
  gatedHarness.created[0].emitClose(1006, '');
  await flushMicrotasks();

  const gatedSlot = gatedPool.getSlot('gw-gated');
  assert.equal(refreshCount, 1);
  assert.equal(gatedSlot.phase, 'offline');
  assert.equal(gatedSlot.authError, true);
  assert.equal(gatedSlot.handshakeRejection?.cause, 'gated-ticket-expired');
  assert.equal(gatedSlot.handshakeRejection?.shouldPromptReLogin, true);
  gatedPool.disconnectAll();
});

test('resolveCapabilityFeedback: 4-way verdict accuracy & 17-locale completeness', () => {
  assert.equal(typeof core.resolveCapabilityFeedback, 'function');
  const store = core.createGatewayCapabilityStore();

  // 1. low-gateway-version (v0.22.5 triggering fileVersionRollback or fsRename legacy)
  store.applyStatusSnapshot('gw-old', {
    rawVersion: '0.22.5',
    versionSource: 'status',
    installId: 'inst-old',
    authRequired: true,
    verified: true,
    transportKind: 'direct-remote',
    clientInstanceId: 'c-old',
    socketGeneration: 1,
    profile: 'default',
  });
  const lowZh = core.resolveCapabilityFeedback(store.getProfile('gw-old'), 'fileVersionRollback', { lang: 'zh' });
  assert.equal(lowZh.reason, 'low-gateway-version');
  assert.equal(lowZh.currentVersion, '0.22.5');
  assert.equal(lowZh.minRequiredVersion, '1.1.2');
  assert.ok(lowZh.upgradeHint && lowZh.upgradeHint.includes('hermes'));
  assert.equal(lowZh.preserveDrafts, true);
  assert.ok(lowZh.message.includes('0.22.5') && lowZh.message.includes('1.1.2'));

  const lowEn = core.resolveCapabilityFeedback(store.getProfile('gw-old'), 'fileVersionRollback', { lang: 'en' });
  assert.equal(lowEn.reason, 'low-gateway-version');
  assert.ok(lowEn.message.includes('0.22.5') && lowEn.message.includes('1.1.2'));

  // 2. backend-disabled (v1.1.2 where fsRename is denied or pending or 501)
  store.applyStatusSnapshot('gw-112', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-112',
    authRequired: true,
    verified: true,
    fsRename: false,
    transportKind: 'direct-remote',
    clientInstanceId: 'c-112',
    socketGeneration: 1,
    profile: 'ssh-box',
  });
  const backendRes = core.resolveCapabilityFeedback(store.getProfile('gw-112'), 'fsRename', {
    profileName: 'ssh-box',
    lang: 'en',
  });
  assert.equal(backendRes.reason, 'backend-disabled');
  assert.equal(backendRes.upgradeHint, null);

  // 3. relay-blocked (v1.1.2 over Relay trying nativePkce or pluginWs)
  store.applyStatusSnapshot('gw-relay', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-r',
    authRequired: true,
    verified: true,
    transportKind: 'relay',
    clientInstanceId: 'c-r',
    socketGeneration: 1,
  });
  const relayRes = core.resolveCapabilityFeedback(store.getProfile('gw-relay'), 'nativePkce', { lang: 'en' });
  assert.equal(relayRes.reason, 'relay-blocked');
  assert.equal(relayRes.upgradeHint, null);
  assert.equal(relayRes.actionKind, 'switch-direct');

  // 4. auth-or-unknown (unverified status or fsRename unknown)
  store.applyStatusSnapshot('gw-unauth', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    authRequired: true,
    verified: false,
    transportKind: 'direct-remote',
    clientInstanceId: 'c-u',
    socketGeneration: 1,
    profile: 'default',
  });
  const authRes = core.resolveCapabilityFeedback(store.getProfile('gw-unauth'), 'fsRename', {
    profileName: 'default',
    lang: 'en',
  });
  assert.equal(authRes.reason, 'auth-or-unknown');
  assert.equal(authRes.actionKind, 'reauthenticate');

  // All 17 locales in CORE_MESSAGES must have all capability feedback keys with identical placeholders
  const langs = Object.keys(core.CORE_MESSAGES);
  assert.equal(langs.length, 17);
  const zhKeys = Object.keys(core.CORE_ZH);
  const capKeys = zhKeys.filter((k) => k.startsWith('capability.'));
  assert.ok(capKeys.length >= 8, 'expected capability.* core i18n keys');
  const extractParams = (s) => (s.match(/\{[\w.-]+\}/g) ?? []).sort();
  for (const lang of langs) {
    const dict = core.CORE_MESSAGES[lang];
    for (const key of capKeys) {
      assert.ok(typeof dict[key] === 'string' && dict[key].trim().length > 0, `missing ${lang}:${key}`);
      assert.deepEqual(extractParams(dict[key]), extractParams(core.CORE_ZH[key]), `placeholder mismatch ${lang}:${key}`);
    }
  }
});

test('eventReducer & parseGatewayReadyParams remain resilient to additive v1.1.2 and main fields', () => {
  const ready = core.parseGatewayReadyParams({
    change_events: true,
    heartbeat: true,
    replay_epoch: 'ep-112',
    session_authority: true,
    resumed_handshake: true,
    replay_paging: true,
    reply_surface: true,
    hud_origin: true,
    automatic_turns: true,
    observe_computer: true,
    profile_skins: { default: {} },
    skin_etag: 'etag-1',
    skin_profile: 'default',
  });
  assert.equal(ready.resumedHandshake, true);
  assert.equal(ready.replayPaging, true);
  assert.equal(ready.replySurface, true);
  assert.equal(ready.hudOrigin, true);
  assert.equal(ready.automaticTurns, true);

  const ctx = { activeSessionIds: ['s-1'], activeStreamingMessageId: 'm-1' };
  const readyActions = core.reduceGatewayEvent(
    {
      type: 'gateway.ready',
      payload: {
        replay_epoch: 'ep-112',
        session_authority: true,
        hud_origin: true,
        replay_paging: true,
        automatic_turns: true,
      },
    },
    ctx,
  );
  assert.equal(readyActions.length, 1);
  assert.equal(readyActions[0].type, 'gateway-ready');
  assert.equal(readyActions[0].replayEpoch, 'ep-112');
  assert.equal(readyActions[0].replayPaging, true);
  assert.equal(readyActions[0].automaticTurns, true);

  // Unknown future events (provider.auth.changed, reasoning.started) & additive message.complete fields must not throw
  assert.deepEqual(
    core.reduceGatewayEvent({ type: 'provider.auth.changed', payload: { provider: 'openai', ok: true } }, ctx),
    [],
  );
  assert.deepEqual(
    core.reduceGatewayEvent({ type: 'reasoning.started', session_id: 's-1', payload: { turn_id: 't-1' } }, ctx),
    [],
  );
  const completeActions = core.reduceGatewayEvent(
    {
      type: 'message.complete',
      session_id: 's-1',
      payload: { content: 'done', silent: true, runtime_footer: 'ok' },
    },
    ctx,
  );
  assert.equal(completeActions.some((a) => a.type === 'turn-completed'), true);
});
