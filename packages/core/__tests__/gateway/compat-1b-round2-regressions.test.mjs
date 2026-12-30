/**
 * Subtask 1B Round 2 regression tests — Core public entrypoints (P1-1, P1-2, P1-4, P1-5, P1-7, P1-8, P2-9..P2-14)
 * (packages/core/__tests__/gateway/compat-1b-round2-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPABILITY_MIN_VERSIONS,
  GatewayConnectionPool,
  classifySkillsRpcError,
  createGatewayCapabilityStore,
  isNegativeCacheEligibleError,
  isReadOnlyProbeMethodAllowed,
  parseGatewayStatusSnapshot,
  refreshAuthenticatedGatewayStatus,
  renameProjectDirectory,
  resolveCapabilityFeedback,
  toGatewayAuthStatusFields,
} from '../../dist/index.js';

function createControllableSocketFactory() {
  const sockets = [];
  const factory = (url) => {
    const sock = {
      url,
      readyState: 0,
      sent: [],
      closed: false,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(raw) {
        this.sent.push(raw);
        try {
          const msg = JSON.parse(raw);
          if (msg.method === 'ping' && msg.id != null) {
            queueMicrotask(() => {
              if (!this.closed) {
                this.onmessage?.({
                  data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }),
                });
              }
            });
          } else if (msg.method === 'client.capabilities' && msg.id != null) {
            queueMicrotask(() => {
              if (!this.closed) {
                this.onmessage?.({
                  data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { server_requests: true } }),
                });
              }
            });
          }
        } catch {
          // ignore non-json
        }
      },
      close(code = 1000, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      emitOpen() {
        this.readyState = 1;
        this.onopen?.();
      },
      emitClose(code, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      emitFrame(obj) {
        this.onmessage?.({ data: JSON.stringify(obj) });
      },
    };
    sockets.push(sock);
    return sock;
  };
  return { factory, sockets };
}

test('P1-1: missing version, dev version, malformed/redacted status, and expired verified:false NEVER authorize legacy shell rename', async () => {
  const store = createGatewayCapabilityStore();
  let shellCalls = 0;
  const execShell = async () => {
    shellCalls += 1;
    return { code: 0, stdout: '', stderr: '' };
  };

  // 1. Versionless verified status must stay unknown (never legacy)
  store.applyStatusSnapshot('gw-nover', {
    verified: true,
    rawVersion: null,
    versionSource: 'fallback',
  });
  assert.equal(store.getProfileCapabilities('gw-nover', 'default').fsRename, 'unknown');
  const noVerRes = await renameProjectDirectory('/srv/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: store.getProfileCapabilities('gw-nover', 'default').fsRename,
    execShell,
  });
  assert.equal(noVerRes.ok, false);
  assert.equal(shellCalls, 0);

  // 2. Unparseable "dev" version must stay unknown (never legacy)
  store.applyStatusSnapshot('gw-dev', {
    verified: true,
    rawVersion: 'dev',
    versionSource: 'status',
  });
  assert.equal(store.getProfileCapabilities('gw-dev', 'default').fsRename, 'unknown');
  const devRes = await renameProjectDirectory('/srv/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: store.getProfileCapabilities('gw-dev', 'default').fsRename,
    execShell,
  });
  assert.equal(devRes.ok, false);
  assert.equal(shellCalls, 0);

  // 3. Verified v0.22.5 followed by explicit verified:false MUST clear statusVerified & legacy fsRename
  store.applyStatusSnapshot('gw-expire', {
    verified: true,
    rawVersion: '0.22.5',
    versionSource: 'status',
  });
  assert.equal(store.getProfileCapabilities('gw-expire', 'default').fsRename, 'legacy');
  assert.equal(store.getProfile('gw-expire').statusVerified, true);

  store.applyStatusSnapshot('gw-expire', {
    verified: false,
    rawVersion: '0.22.5',
  });
  assert.equal(store.getProfile('gw-expire').statusVerified, false);
  assert.equal(store.getProfileCapabilities('gw-expire', 'default').statusVerified, false);
  assert.equal(store.getProfileCapabilities('gw-expire', 'default').fsRename, 'unknown');
  const expiredRes = await renameProjectDirectory('/srv/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: store.getProfileCapabilities('gw-expire', 'default').fsRename,
    execShell,
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(shellCalls, 0);

  // 4. refreshAuthenticatedGatewayStatus must NOT mark empty {} or non-status JSON as statusVerified: true
  const preLogin = parseGatewayStatusSnapshot({ auth_required: true });
  const emptyRefreshed = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin,
    fetchStatus: async () => ({ ok: true, json: async () => ({}) }),
  });
  assert.notEqual(emptyRefreshed.statusVerified, true);

  const randomRefreshed = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin,
    fetchStatus: async () => ({ ok: true, json: async () => ({ hello: 'world' }) }),
  });
  assert.notEqual(randomRefreshed.statusVerified, true);

  // 5. Positive verified v0.22.5 still authorizes legacy shell rename
  store.applyStatusSnapshot('gw-legacy', {
    verified: true,
    rawVersion: '0.22.5',
    versionSource: 'status',
  });
  assert.equal(store.getProfileCapabilities('gw-legacy', 'default').fsRename, 'legacy');
  const okLegacy = await renameProjectDirectory('/srv/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: store.getProfileCapabilities('gw-legacy', 'default').fsRename,
    execShell,
  });
  assert.equal(okLegacy.ok, true);
  assert.equal(shellCalls, 1);
});

test('P1-2: toGatewayAuthStatusFields returns actual authRequired and preserves explicit null rawVersion', () => {
  const gated = parseGatewayStatusSnapshot({
    auth_required: true,
    version: '1.1.2',
    install_id: 'inst-gated',
    fs_rename: true,
    config_unset: ['model'],
    profile_import: true,
  });
  const gatedFields = toGatewayAuthStatusFields({ ...gated, statusVerified: true });
  assert.equal(gatedFields.authRequired, true);
  assert.equal(gatedFields.rawVersion, '1.1.2');
  assert.equal(gatedFields.statusVerified, true);

  const ungatedNoVer = parseGatewayStatusSnapshot({ auth_required: false });
  const ungatedNoVerFields = toGatewayAuthStatusFields(ungatedNoVer);
  assert.equal(ungatedNoVerFields.authRequired, false);
  assert.equal(ungatedNoVerFields.rawVersion, null);
  assert.notEqual(ungatedNoVerFields.statusVerified, true);

  const ungated0225 = parseGatewayStatusSnapshot({ auth_required: false, version: '0.22.5' });
  const ungated0225Fields = toGatewayAuthStatusFields(ungated0225);
  assert.equal(ungated0225Fields.authRequired, false);
  assert.equal(ungated0225Fields.statusVerified, true);
});

test('P1-4: monotonic invalidationVersion rejects late probes & late status writes across EVERY invalidator', () => {
  const invalidators = [
    {
      name: 'gateway-restart',
      trigger: (store) => store.recordGatewayRestartCompleted('gw'),
    },
    {
      name: 'install-id-change',
      trigger: (store) =>
        store.applyStatusSnapshot('gw', { verified: true, rawVersion: '1.1.2', installId: 'inst-new' }),
    },
    {
      name: 'replay-epoch-change',
      trigger: (store) => store.applyGatewayReady('gw', { replayEpoch: 'ep-2' }),
    },
    {
      name: 'downgrade-1.1.2-to-1.0.7',
      trigger: (store) =>
        store.applyStatusSnapshot('gw', { verified: true, rawVersion: '1.0.7', installId: 'inst-1' }),
    },
    {
      name: 'downgrade-1.1.2-to-0.22.5',
      trigger: (store) =>
        store.applyStatusSnapshot('gw', { verified: true, rawVersion: '0.22.5', installId: 'inst-1' }),
    },
    {
      name: 'explicit-auth-loss',
      trigger: (store) => store.applyStatusSnapshot('gw', { verified: false }),
    },
    {
      name: 'transport-switch-away-and-back',
      trigger: (store) => {
        store.invalidateGateway('gw', 'transport-switch', { transportKind: 'relay' });
        store.invalidateGateway('gw', 'transport-switch', { transportKind: 'direct-remote' });
      },
    },
  ];

  for (const inv of invalidators) {
    const store = createGatewayCapabilityStore();
    store.applyStatusSnapshot('gw', {
      verified: true,
      rawVersion: '1.1.2',
      installId: 'inst-1',
      transportKind: 'direct-remote',
      fsRename: true,
    });
    store.applyGatewayReady('gw', { replayEpoch: 'ep-1' });
    const staleFence = store.captureWriteFence('gw', 'default');
    assert.equal(typeof staleFence.invalidationVersion, 'number', `${inv.name}: fence must carry invalidationVersion`);

    inv.trigger(store);

    assert.equal(store.isFenceValid(staleFence), false, `${inv.name}: old fence must become invalid`);
    const acceptedProbe = store.recordProbeResult(staleFence, {
      capability: 'promptSubmitReplyTo',
      ok: true,
    });
    assert.equal(acceptedProbe, false, `${inv.name}: late probe must be rejected`);
    if (inv.name.startsWith('downgrade')) {
      assert.notEqual(
        store.getProfile('gw').rpcFields.promptSubmitReplyTo,
        'supported',
        `${inv.name}: late probe must never resurrect promptSubmitReplyTo: supported`,
      );
    }

    // Late fenced status write must also be dropped
    const beforeStatus = store.getProfile('gw');
    store.applyStatusSnapshot(
      'gw',
      { verified: true, rawVersion: '1.1.2', fsRename: true, profile: 'work' },
      staleFence,
    );
    assert.equal(
      store.getProfileCapabilities('gw', 'work').fsRename,
      beforeStatus.byProfile.work?.fsRename ?? 'unknown',
      `${inv.name}: late fenced status write must be dropped`,
    );
  }
});

test('P1-5: per-socket wasConnected, terminal latch across wakeSlot online, and direct-loopback winner on relay-configured slot', async () => {
  // 1. After CONNECTED on socket 1, mid-session 1006 reconnects, and pre-open 4403 on socket 2 IS classified & latched
  const { factory, sockets } = createControllableSocketFactory();
  const pool = new GatewayConnectionPool({
    socketFactory: factory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    authenticateGateway: async () => ({
      ok: true,
      ticket: 'tk-1',
      version: '1.1.2',
      rawVersion: '1.1.2',
      authRequired: true,
      statusVerified: true,
      activeRouteKind: 'direct',
      activeEndpointUrl: 'http://127.0.0.1:9119',
    }),
    inspectHandshakeRejection: async () => ({ ok: true, authRequired: true }),
  });

  pool.addGateway({
    id: 'gw-latched',
    name: 'Relay+Direct',
    url: 'https://inst-1.relay.hermes.internal',
    routeKind: 'relay',
    relay: { instanceId: 'inst-1', gwPubKey: 'ab'.repeat(32) },
  });
  const flushMicrotasks = async (turns = 12) => {
    for (let i = 0; i < turns; i += 1) await Promise.resolve();
  };
  await pool.connectGateway('gw-latched');
  assert.equal(sockets.length, 1);
  sockets[0].emitOpen();
  await flushMicrotasks();
  assert.equal(pool.getSlot('gw-latched')?.connected, true);

  // Mid-session 1006 after CONNECTED must NOT trigger handshake rejection; replacement socket opens
  sockets[0].emitClose(1006, '');
  await flushMicrotasks();
  assert.equal(pool.getSlot('gw-latched')?.handshakeRejection, undefined);

  // Trigger replacement socket explicitly via reconnect and close pre-open with 4403
  await pool.connectGateway('gw-latched');
  const sock2 = sockets[sockets.length - 1];
  sock2.emitClose(4403, 'Origin rejected');
  await flushMicrotasks();
  assert.equal(pool.getSlot('gw-latched')?.handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');

  // Background wakeSlot('online') MUST stay latched and NOT open another socket
  const countBeforeWake = sockets.length;
  const wakeRes = await pool.wakeSlot('gw-latched', 'online');
  assert.equal(wakeRes, 'disconnected');
  assert.equal(sockets.length, countBeforeWake, 'wakeSlot(online) must NOT bypass WS_ORIGIN_REJECTED latch');

  // 2. Direct-loopback winner on a relay-configured slot must NOT skip loopback classification
  const { factory: f2, sockets: s2 } = createControllableSocketFactory();
  const pool2 = new GatewayConnectionPool({
    socketFactory: f2,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    authenticateGateway: async () => ({
      ok: true,
      version: '1.1.2',
      rawVersion: '1.1.2',
      authRequired: false,
      statusVerified: true,
      statusExtras: { privateLaunch: true },
      activeRouteKind: 'direct',
      activeEndpointUrl: 'http://127.0.0.1:9119',
    }),
    inspectHandshakeRejection: async () => ({
      ok: true,
      authRequired: false,
      privateLaunch: true,
    }),
  });
  pool2.addGateway({
    id: 'gw-hybrid-loopback',
    name: 'Hybrid Loopback',
    url: 'https://inst-2.relay.hermes.internal',
    routeKind: 'relay',
    relay: { instanceId: 'inst-2', gwPubKey: 'cd'.repeat(32) },
  });
  await pool2.connectGateway('gw-hybrid-loopback');
  assert.equal(s2.length, 1);
  s2[0].emitClose(1006, '');
  await flushMicrotasks();
  assert.equal(
    pool2.getSlot('gw-hybrid-loopback')?.handshakeRejection?.diagnosticCode,
    'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED',
  );
  const beforeWake2 = s2.length;
  assert.equal(await pool2.wakeSlot('gw-hybrid-loopback', 'online'), 'disconnected');
  assert.equal(s2.length, beforeWake2);

  pool.disconnectAll();
  pool2.disconnectAll();
});

test('P1-7: socket close invalidates immediately, re-auth binds to opening socket generation, and wrapped gateway.ready is handled', async () => {
  const { factory, sockets } = createControllableSocketFactory();
  let authCount = 0;
  const pool = new GatewayConnectionPool({
    socketFactory: factory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    authenticateGateway: async () => {
      authCount += 1;
      return {
        ok: true,
        ticket: `tk-${authCount}`,
        version: '1.1.2',
        rawVersion: '1.1.2',
        installId: 'inst-p17',
        authRequired: true,
        statusVerified: true,
        statusMetadata: { fsRename: true, configUnset: ['model'] },
        statusExtras: { profileImport: true },
        activeRouteKind: 'direct',
        activeEndpointUrl: 'https://gw.example',
      };
    },
  });

  const flushMicrotasks = async (turns = 12) => {
    for (let i = 0; i < turns; i += 1) await Promise.resolve();
  };
  pool.addGateway({ id: 'gw-p17', name: 'P17', url: 'https://gw.example' });
  await pool.connectGateway('gw-p17');
  assert.equal(sockets.length, 1);
  sockets[0].emitOpen();
  await flushMicrotasks();

  // Wrapped gateway.ready ({ method: 'event', params: { type: 'gateway.ready', payload } }) must apply!
  sockets[0].emitFrame({
    jsonrpc: '2.0',
    method: 'event',
    params: {
      type: 'gateway.ready',
      payload: { replay_epoch: 'e1', session_authority: true, replay_paging: true, hud_origin: true },
    },
  });
  const cap1 = pool.getCapabilityProfile('gw-p17');
  assert.equal(cap1.replayEpoch, 'e1');
  assert.equal(cap1.transport.replayPaging, true);
  assert.equal(cap1.statusVerified, true);
  assert.equal(cap1.features.profileImport, 'supported');

  // Record a negative entry & capture fence before mid-session close
  const fenceBeforeClose = pool.getCapabilityStore().captureWriteFence('gw-p17', 'default');
  pool.getCapabilityStore().recordProbeResult(fenceBeforeClose, {
    capability: 'pendingMemoryReview',
    ok: false,
    error: { rpcCode: -32601 },
  });
  assert.equal(pool.getCapabilityProfile('gw-p17').features.pendingMemoryReview, 'unsupported');

  // Close socket: previous negative entry & fence must be invalidated immediately on close!
  sockets[0].emitClose(1006, 'network drop');
  assert.equal(
    pool.getCapabilityStore().isFenceValid(fenceBeforeClose),
    false,
    'fence before close must be invalidated immediately on socket close',
  );
  assert.equal(
    pool.getCapabilityProfile('gw-p17').features.pendingMemoryReview,
    'unknown',
    'negative entry before close must be cleared immediately on socket close',
  );

  // Automatic reconnect via client.connect() (triggers resolveUrl re-auth then openWebSocket)
  const slot = pool.getSlot('gw-p17');
  slot.client.connect();
  await flushMicrotasks();
  assert.equal(sockets.length, 2);
  sockets[1].emitOpen();
  await flushMicrotasks();

  // Ready on the newly opened socket with SAME epoch e1 must preserve freshly authenticated status!
  sockets[1].emitFrame({
    jsonrpc: '2.0',
    method: 'gateway.ready',
    params: { replay_epoch: 'e1', session_authority: true, replay_paging: true },
  });
  const cap2 = pool.getCapabilityProfile('gw-p17');
  assert.equal(cap2.statusVerified, true, 'ready on opening socket must NOT wipe newly verified status');
  assert.equal(cap2.auth.required, true);
  assert.equal(cap2.features.profileImport, 'supported');
  assert.equal(pool.getCapabilityStore().getProfileCapabilities('gw-p17', 'default').fsRename, 'supported');

  // Wrapped gateway.ready with CHANGED epoch e2 must invalidate old epoch & record e2
  const fenceE1 = pool.getCapabilityStore().captureWriteFence('gw-p17', 'default');
  sockets[1].emitFrame({
    jsonrpc: '2.0',
    method: 'event',
    params: {
      type: 'gateway.ready',
      payload: { replay_epoch: 'e2', session_authority: true, replay_paging: true },
    },
  });
  assert.equal(pool.getCapabilityProfile('gw-p17').replayEpoch, 'e2');
  assert.equal(pool.getCapabilityStore().isFenceValid(fenceE1), false);

  pool.disconnectAll();
});

test('P1-8: pool.updateGatewayConfig installId change immediately invalidates caches and prior fences', () => {
  const pool = new GatewayConnectionPool({ enableHeartbeat: false, enableLifecycleWake: false });
  pool.addGateway({ id: 'g', name: 'G', url: 'https://gw.example', installId: 'first' });
  const store = pool.getCapabilityStore();
  store.applyStatusSnapshot('g', {
    verified: true,
    rawVersion: '1.1.2',
    installId: 'first',
    fsRename: true,
  });
  const fenceBefore = store.captureWriteFence('g', 'default');
  store.recordProbeResult(fenceBefore, {
    capability: 'providerAuthHealth',
    ok: false,
    error: { rpcCode: -32601 },
  });

  pool.updateGatewayConfig('g', { installId: 'second' });
  assert.equal(pool.getCapabilityProfile('g').installId, 'second');
  assert.equal(store.isFenceValid(fenceBefore), false);
  assert.equal(store.getProfileCapabilities('g', 'default').fsRename, 'unknown');
  assert.equal(pool.getCapabilityProfile('g').features.providerAuthHealth, 'unknown');
});

test('P2-9: isReadOnlyProbeMethodAllowed uses positive allowlist and rejects known writes & unknowns', () => {
  // Known writes and unknown RPC methods MUST be denied
  for (const denied of [
    'groups.disband',
    'projects.add_folder',
    'session.interrupt',
    'approval.save_rule',
    'rollback.file_restore',
    'unknown.rpc.method',
    'foo.bar',
  ]) {
    assert.equal(isReadOnlyProbeMethodAllowed(denied), false, `${denied} must be denied`);
  }
  assert.equal(isReadOnlyProbeMethodAllowed('/api/fs/rename', 'POST'), false);
  assert.equal(isReadOnlyProbeMethodAllowed('/api/unknown/route', 'GET'), false);

  // Known safe read-only RPCs & GET routes MUST be allowed
  for (const allowed of ['gateway.capabilities', 'profiles.list', 'provider.auth.status', 'rollback.file_history']) {
    assert.equal(isReadOnlyProbeMethodAllowed(allowed), true, `${allowed} must be allowed`);
  }
  assert.equal(isReadOnlyProbeMethodAllowed('/api/status', 'GET'), true);
  assert.equal(isReadOnlyProbeMethodAllowed('/api/skills', 'GET'), true);
});

test('P2-10 & P2-11: non-capability HTTP precedence, exact Pydantic extra-field matching, and strict /api/fs/rename success schema', async () => {
  // Mixed 401/503 + RPC -32601 MUST NOT be eligible for negative cache
  assert.equal(isNegativeCacheEligibleError({ status: 401, rpcCode: -32601 }), false);
  assert.equal(isNegativeCacheEligibleError({ status: 503, rpcCode: -32601 }), false);
  assert.equal(isNegativeCacheEligibleError({ status: 403, message: 'atomic_rename_unsupported' }), false);
  assert.equal(isNegativeCacheEligibleError({ status: 502, message: 'rename_backend_unsupported' }), false);

  // Pydantic type error on recognized field MUST NOT mark field unsupported
  assert.equal(
    isNegativeCacheEligibleError({
      rpcCode: 4001,
      fieldName: 'reply_to',
      message: 'invalid_params: reply_to must be a string',
    }),
    false,
  );
  // Exact field boundary: reply_to_id must not match reply_to
  assert.equal(
    isNegativeCacheEligibleError({
      rpcCode: 4000,
      fieldName: 'reply_to',
      message: 'Extra inputs are not permitted: reply_to_id',
    }),
    false,
  );
  // Genuine unknown/extra field MUST return true
  assert.equal(
    isNegativeCacheEligibleError({
      rpcCode: 4000,
      fieldName: 'reply_to',
      message: 'Extra inputs are not permitted: reply_to',
    }),
    true,
  );

  // renameProjectDirectory: HTTP 403 & HTTP 502 containing unsupported text MUST NOT mark denied
  let updatedTo = null;
  for (const errMsg of [
    'HTTP 403: access denied to /x/atomic_rename_unsupported',
    'HTTP 502: Relay proxy failed rename_backend_unsupported',
  ]) {
    updatedTo = null;
    const res = await renameProjectDirectory('/srv/a', 'b', {
      gatewayUrl: 'https://gw.example',
      fsRenameCapability: 'supported',
      platformBridge: {
        httpProxy: async () => {
          throw new Error(errMsg);
        },
      },
      onFsRenameCapabilityUpdate: (next) => {
        updatedTo = next;
      },
    });
    assert.equal(res.ok, false);
    assert.equal(updatedTo, null, `must NOT mark denied on ${errMsg}`);
  }

  // P2-11: {} and { code: 'rename_backend_unsupported' } MUST NOT synthesize ok:true
  const emptyObjRes = await renameProjectDirectory('/opt/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => ({}) },
  });
  assert.equal(emptyObjRes.ok, false, '{} must fail safely without fabricating /opt/b');

  let markedDeniedOnCode = false;
  const codeOnlyRes = await renameProjectDirectory('/opt/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => ({ status: 501, code: 'rename_backend_unsupported' }) },
    onFsRenameCapabilityUpdate: (next) => {
      if (next === 'denied') markedDeniedOnCode = true;
    },
  });
  assert.equal(codeOnlyRes.ok, false);
  assert.equal(codeOnlyRes.code, 'FS_RENAME_DENIED');
  assert.equal(markedDeniedOnCode, true);
});

test('P2-12, P2-13, P2-14: feedback precedence, unreleased minima, skills -32601 accuracy, and URL sanitization', () => {
  const store = createGatewayCapabilityStore();

  // P2-12: Relay 403 on supported fsRename -> relay-blocked
  store.applyStatusSnapshot('gw-r', {
    verified: true,
    rawVersion: '1.1.2',
    transportKind: 'relay',
    fsRename: true,
  });
  const relayFs = resolveCapabilityFeedback(store.getProfile('gw-r'), 'fsRename', {
    error: { status: 403, source: 'relay', message: 'Relay sidecar blocked' },
  });
  assert.equal(relayFs.reason, 'relay-blocked');

  // P2-12: Unverified 0.22.5 profile + direct 403 -> auth-or-unknown (NOT low-gateway-version)
  store.applyStatusSnapshot('gw-old-unauth', {
    verified: false,
    rawVersion: '0.22.5',
    transportKind: 'direct-remote',
  });
  const unauth403 = resolveCapabilityFeedback(store.getProfile('gw-old-unauth'), 'promptSubmitReplyTo', {
    error: { status: 403, source: 'gateway', message: 'Forbidden' },
  });
  assert.equal(unauth403.reason, 'auth-or-unknown');

  // P2-12: 1.1.2 profile + RPC -32601 for profileImport MUST NOT tell 1.1.2 it needs 1.1.2
  store.applyStatusSnapshot('gw-112', {
    verified: true,
    rawVersion: '1.1.2',
    transportKind: 'direct-remote',
  });
  const selfVersion = resolveCapabilityFeedback(store.getProfile('gw-112'), 'profileImport', {
    error: { rpcCode: -32601, message: 'Method not found' },
  });
  assert.notEqual(selfVersion.reason, 'low-gateway-version');

  // P2-12: main-only unreleased features have null minRequiredVersion & never claim 1.1.2 on 1.0.7
  assert.equal(CAPABILITY_MIN_VERSIONS.groupWorkspace, null);
  assert.equal(CAPABILITY_MIN_VERSIONS.promptSendQueuedNext, null);
  store.applyStatusSnapshot('gw-107', {
    verified: true,
    rawVersion: '1.0.7',
    transportKind: 'direct-remote',
  });
  for (const capId of ['groupWorkspace', 'promptSendQueuedNext']) {
    const fb = resolveCapabilityFeedback(store.getProfile('gw-107'), capId, {
      error: { rpcCode: -32601 },
    });
    assert.equal(fb.minRequiredVersion, null);
    assert.doesNotMatch(fb.message, /1\.1\.2/);
  }

  // P2-13 & P2-14: skills.manage -32601 and URL sanitization in zh-CN & en-US
  const rpcUnsupported = classifySkillsRpcError({ code: -32601, message: 'Method not found' }, 'en');
  assert.equal(rpcUnsupported.kind, 'method-unsupported');
  assert.notEqual(rpcUnsupported.capabilityReason, 'low-gateway-version');

  for (const lang of ['zh', 'en']) {
    const revokedWithUrl = classifySkillsRpcError(
      { code: -32000, message: 'Revoked by https://private.example/hidden at /var/secret/key' },
      lang,
    );
    assert.equal(revokedWithUrl.kind, 'skill-revoked');
    assert.doesNotMatch(revokedWithUrl.userMessage, /https?:\/\//i);
    assert.doesNotMatch(revokedWithUrl.userMessage, /private\.example/i);
    assert.doesNotMatch(revokedWithUrl.userMessage, /\/var\/secret/);
  }
});
