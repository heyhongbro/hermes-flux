/**
 * Subtask 1B Core Full-Branch Coverage Suite:
 * Exercises all edge branches of capabilities, capabilityFeedback, wsHandshakeRejection,
 * statusSnapshot extras, directoryPickerService /api/fs/rename, skillsCompat, and GatewayConnectionPool.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GatewayConnectionPool,
  classifySkillsRestError,
  classifySkillsRpcError,
  classifyWsHandshakeRejection,
  compareGatewaySemver,
  createGatewayCapabilityStore,
  isNegativeCacheEligibleError,
  isPotentialWsHandshakeRejection,
  isReadOnlyProbeMethodAllowed,
  mergeGatewayStatusSnapshots,
  normalizeRestSkillsList,
  parseGatewayReadyParams,
  parseGatewayStatusSnapshot,
  renameProjectDirectory,
  resolveCapabilityFeedback,
  resolveTransportKind,
  sanitizeCapabilityNoticeText,
  toGatewayAuthStatusFields,
} from '../../dist/index.js';

function createSocketHarness() {
  const created = [];
  const socketFactory = (url) => {
    const sock = {
      url,
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send() {},
      close(code = 1000, reason = '') {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason });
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

async function flush(n = 10) {
  for (let i = 0; i < n; i += 1) await Promise.resolve();
}

test('capabilities: resolveTransportKind, compareGatewaySemver, guards, all recordProbeResult & ready branches', () => {
  assert.equal(resolveTransportKind('https://inst.relay.hermes.internal'), 'relay');
  assert.equal(resolveTransportKind('https://gw.example', 'relay'), 'relay');
  assert.equal(resolveTransportKind('http://127.0.0.1:9119'), 'direct-loopback');
  assert.equal(resolveTransportKind('https://gw.example:9119'), 'direct-remote');

  assert.equal(compareGatewaySemver(null, '1.0.0'), null);
  assert.equal(compareGatewaySemver('invalid', '1.0.0'), null);
  assert.equal(compareGatewaySemver('v1.0.7', '1.0.7'), 0);
  assert.equal(compareGatewaySemver('1.0.7', '1.1.2'), -1);
  assert.equal(compareGatewaySemver('1.1.2', '1.0.7'), 1);

  assert.equal(isNegativeCacheEligibleError(undefined), false);
  assert.equal(isNegativeCacheEligibleError({ rpcCode: 4000, message: 'Extra inputs are not permitted' }), false);
  assert.equal(isNegativeCacheEligibleError({ rpcCode: 4000, message: 'Extra inputs: reply_to', fieldName: '   ' }), false);
  assert.equal(isNegativeCacheEligibleError({ message: 'relay sidecar blocked' }), false);
  assert.equal(isNegativeCacheEligibleError({ status: 418 }), false);

  assert.equal(isReadOnlyProbeMethodAllowed('   '), false);
  assert.equal(isReadOnlyProbeMethodAllowed('/api/status'), false);
  assert.equal(isReadOnlyProbeMethodAllowed('custom.create'), false);

  const store = createGatewayCapabilityStore();
  // Omitted version verified status MUST stay unknown (never authorize legacy shell rename without positive semver < 1.0.7)
  store.applyStatusSnapshot('gw-nover', {
    rawVersion: null,
    authRequired: false,
    verified: true,
    transportKind: 'direct-loopback',
    privateLaunch: true,
    launchLink: true,
    authProviders: ['basic'],
    authFlows: ['native_pkce'],
    clientInstanceId: 'c1',
    socketGeneration: 1,
  });
  assert.equal(store.getProfileCapabilities('gw-nover').fsRename, 'unknown');

  // v1.1.2 verified without fs_rename key -> stays unknown (safety-first)
  store.applyStatusSnapshot('gw-miss', {
    rawVersion: '1.1.2',
    authRequired: true,
    verified: true,
    configUnset: [],
    transportKind: 'direct-remote',
    clientInstanceId: 'c2',
    socketGeneration: 1,
  });
  assert.equal(store.getProfileCapabilities('gw-miss').fsRename, 'unknown');

  const fence = store.captureWriteFence('gw-miss', 'default');
  // Exercise every switch arm in applyCapabilityStateToProfile + fsRename probe paths
  for (const cap of [
    'foldedHello',
    'promptSubmitReplyTo',
    'promptReplaceQueuedReplyTo',
    'promptCancelBatch',
    'promptSendQueuedNext',
    'providerAuthHealth',
    'fileVersionRollback',
    'pendingMemoryReview',
    'approvalRuleSave',
    'safePausedCronDraft',
    'sharedProjectAgents',
    'groupWorkspace',
    'stagedFileUpload',
    'recheckDetachedHold',
    'profileImport',
    'inlineHeartbeat',
  ]) {
    assert.equal(store.recordProbeResult(fence, { capability: cap, ok: true }), true);
    assert.equal(
      store.recordProbeResult(fence, { capability: cap, ok: false, error: { status: 501 } }),
      true,
    );
  }
  assert.equal(
    store.recordProbeResult(fence, { capability: 'providerAuthHealth', ok: false, error: { rpcCode: -32601 } }),
    true,
  );
  assert.equal(
    store.recordProbeResult(fence, { capability: 'providerAuthHealth', ok: false, error: { status: 404, isCollectionRoute: true } }),
    true,
  );
  assert.equal(store.recordProbeResult(fence, { capability: 'fsRename', ok: true }), true);
  assert.equal(store.getProfileCapabilities('gw-miss').fsRename, 'supported');
  assert.equal(store.recordProbeResult(fence, { capability: 'fsRename', ok: false, error: { status: 501 } }), true);
  assert.equal(store.getProfileCapabilities('gw-miss').fsRename, 'denied');
  assert.equal(store.recordProbeResult(fence, { capability: 'fsRename', ok: false, fsRenameState: 'pending' }), true);
  assert.equal(store.getProfileCapabilities('gw-miss').fsRename, 'pending');
  assert.equal(store.recordProbeResult(fence, { capability: 'fsRename', ok: false, error: { status: 500 } }), true);
  assert.equal(store.getProfileCapabilities('gw-miss').fsRename, 'pending');

  // applyGatewayReady stale fence & resumedHandshake: false & socket reconnected
  const staleFence = { ...fence, socketGeneration: 999 };
  store.applyGatewayReady('gw-miss', { replayEpoch: 'ep-ignored', resumedHandshake: false }, staleFence);
  assert.equal(store.getProfile('gw-miss').replayEpoch, null);
  store.applyGatewayReady('gw-miss', { replayEpoch: 'ep-1', resumedHandshake: false, socketGeneration: 2 });
  assert.equal(store.getProfile('gw-miss').transport.foldedHello, 'unsupported');
  store.removeGateway('gw-miss');
  assert.equal(store.isFenceValid(fence), false);
});

test('capabilityFeedback: exercises all readCapabilityState arms and 4-way edge cases', () => {
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-all', {
    rawVersion: '1.1.2',
    versionSource: 'status',
    authRequired: true,
    verified: true,
    fsRenamePending: true,
    configUnset: [],
    transportKind: 'direct-remote',
    clientInstanceId: 'ca',
    socketGeneration: 1,
    profile: 'default',
  });
  store.applyGatewayReady('gw-all', {
    replayEpoch: 'ep-1',
    sessionAuthority: true,
    heartbeat: true,
    changeEvents: true,
    resumedHandshake: true,
    replayPaging: true,
    automaticTurns: true,
  });

  const p = store.getProfile('gw-all');
  // Exercise fsRename pending, configUnset managed [], 401 auth error, -32601 unknown version, and every readCapabilityState arm
  assert.equal(resolveCapabilityFeedback(p, 'fsRename', { profileName: 'default', lang: 'en' }).actionKind, 'retry');
  assert.equal(resolveCapabilityFeedback(p, 'configUnset', { profileName: 'default', lang: 'en' }).reason, 'backend-disabled');
  assert.equal(resolveCapabilityFeedback(p, 'providerAuthHealth', { error: { status: 401 }, lang: 'en' }).reason, 'auth-or-unknown');
  assert.equal(resolveCapabilityFeedback(p, 'providerAuthHealth', { error: { code: 'SKILL_REVOKED', detail: 'Revoked' }, lang: 'en' }).reason, 'backend-disabled');

  const expectedReasons = {
    foldedHello: 'auth-or-unknown',
    replayPaging: 'auth-or-unknown',
    inlineHeartbeat: 'auth-or-unknown',
    changeEvents: 'auth-or-unknown',
    automaticTurns: 'auth-or-unknown',
    promptSubmitReplyTo: 'auth-or-unknown',
    promptReplaceQueuedReplyTo: 'auth-or-unknown',
    promptCancelBatch: 'auth-or-unknown',
    promptSendQueuedNext: 'auth-or-unknown',
    providerAuthHealth: 'auth-or-unknown',
    fileVersionRollback: 'auth-or-unknown',
    skillsRevoked: 'auth-or-unknown',
  };
  for (const [cap, expectedReason] of Object.entries(expectedReasons)) {
    const fb = resolveCapabilityFeedback(p, cap, { lang: 'en' });
    assert.equal(fb.reason, expectedReason, `${cap} should resolve to ${expectedReason}`);
  }

  // Fallback with statusVerified=true -> actionKind='refresh-status'
  assert.equal(resolveCapabilityFeedback(p, 'groupWorkspace', { lang: 'en' }).actionKind, 'refresh-status');

  // low-gateway-version with null currentVersion & -32601
  const emptyProfile = store.getProfile('gw-unknown-ver');
  const lowNull = resolveCapabilityFeedback(emptyProfile, 'fileVersionRollback', {
    error: { rpcCode: -32601 },
    lang: 'en',
  });
  assert.equal(lowNull.reason, 'low-gateway-version');
  assert.equal(lowNull.currentVersion, null);
  assert.equal(lowNull.bodyKey, 'capability.lowVersionBodyUnknownCurrent');

  // Sanitization fails closed on unquoted Windows & POSIX paths while preserving safe quoted text
  assert.equal(
    sanitizeCapabilityNoticeText('Blocked at C:\\Users\\alice.smith\\skills\\alpha.'),
    'Blocked',
  );
  assert.equal(
    sanitizeCapabilityNoticeText('Blocked at /home/用户名/skills, retry later'),
    'Blocked',
  );
  assert.equal(
    sanitizeCapabilityNoticeText('Blocked "safe label" via "https://private.example/secret" (1.1.2)'),
    'Blocked "safe label" (1.1.2)',
  );
  assert.equal(
    sanitizeCapabilityNoticeText('Blocked "10.0.0.1" and "fe80::1" and "priv.internal"'),
    'Blocked and and',
  );
  assert.equal(
    sanitizeCapabilityNoticeText('Revoked at "unclosed /home/user/secret'),
    'Revoked',
  );
  assert.equal(
    sanitizeCapabilityNoticeText("Blocked 'safe's label' at /home/user/secret"),
    "Blocked 'safe's label'",
  );
  assert.equal(
    sanitizeCapabilityNoticeText('/home/user/secret (1.1.2)'),
    '(1.1.2)',
  );

  // relay-blocked via pluginWs & via relay 502 error
  store.applyStatusSnapshot('gw-rel', {
    rawVersion: '1.1.2',
    transportKind: 'relay',
    clientInstanceId: 'cr',
    socketGeneration: 1,
  });
  const pr = store.getProfile('gw-rel');
  assert.equal(resolveCapabilityFeedback(pr, 'pluginWs', { lang: 'en' }).reason, 'relay-blocked');
  assert.equal(
    resolveCapabilityFeedback(pr, 'pendingMemoryReview', { error: { status: 502, detail: 'upstream redirect blocked' }, lang: 'en' }).reason,
    'relay-blocked',
  );
  // Relay transport with transport flags false
  store.applyGatewayReady('gw-rel', { heartbeat: false, changeEvents: false, replayPaging: false, automaticTurns: false });
  assert.equal(resolveCapabilityFeedback(store.getProfile('gw-rel'), 'inlineHeartbeat', { lang: 'en' }).reason, 'auth-or-unknown');
  assert.equal(resolveCapabilityFeedback(store.getProfile('gw-rel'), 'changeEvents', { lang: 'en' }).reason, 'auth-or-unknown');
  assert.equal(resolveCapabilityFeedback(store.getProfile('gw-rel'), 'replayPaging', { lang: 'en' }).reason, 'auth-or-unknown');
  assert.equal(resolveCapabilityFeedback(store.getProfile('gw-rel'), 'automaticTurns', { lang: 'en' }).reason, 'auth-or-unknown');
});

test('statusSnapshot: parses & merges statusExtras (profileImport, privateLaunch, launchLink, boundHost, authProviders, authFlows)', () => {
  const pre = parseGatewayStatusSnapshot({
    auth_required: true,
    version: '1.1.2',
    bound_host: '127.0.0.1',
    auth_providers: ['basic', 'nous'],
    auth_flows: ['native_pkce'],
    private_launch: false,
    launch_link: true,
  });
  assert.deepEqual(pre.statusExtras, {
    privateLaunch: false,
    launchLink: true,
    boundHost: '127.0.0.1',
    authProviders: ['basic', 'nous'],
    authFlows: ['native_pkce'],
  });

  const post = parseGatewayStatusSnapshot({
    install_id: 'inst-1',
    fs_rename: true,
    profile_import: true,
  });
  const merged = mergeGatewayStatusSnapshots(pre, { ...post, statusVerified: true });
  assert.equal(merged.statusVerified, true);
  assert.equal(merged.statusExtras?.profileImport, true);
  assert.equal(merged.statusExtras?.boundHost, '127.0.0.1');
  const fields = toGatewayAuthStatusFields(merged);
  assert.equal(fields.statusVerified, true);
  assert.equal(fields.statusExtras?.profileImport, true);
});

test('wsHandshakeRejection & GatewayConnectionPool: covers non-rejection, retry-once success, inspector throw, and origin rejection', async () => {
  assert.equal(
    isPotentialWsHandshakeRejection({
      code: 1000,
      reason: 'Unexpected server response: 403',
      wasConnected: false,
      isRelayRoute: false,
      isLoopbackRoute: true,
    }),
    true,
  );
  assert.equal(
    classifyWsHandshakeRejection({
      close: { code: 1000, wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
      priorRetryCount: 0,
    }).isHandshakeRejection,
    false,
  );
  assert.equal(
    classifyWsHandshakeRejection({
      close: { code: 1006, wasConnected: false, isRelayRoute: false, isLoopbackRoute: false },
      statusProbe: { ok: true, authRequired: false, privateLaunch: false },
      priorRetryCount: 0,
    }).isHandshakeRejection,
    false,
  );

  // Pool: refreshWsTicket succeeds -> rebinds & connects new socket; inspectHandshakeRejection throws -> falls back to capabilityStore
  const h = createSocketHarness();
  let inspectThrows = true;
  const pool = new GatewayConnectionPool({
    socketFactory: h.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => ({
      ok: true,
      ticket: 't1',
      version: '1.1.2',
      authRequired: true,
      statusVerified: true,
    }),
    inspectHandshakeRejection: async () => {
      if (inspectThrows) {
        inspectThrows = false;
        throw new Error('probe timeout');
      }
      return { ok: true, authRequired: true };
    },
    refreshWsTicket: async () => ({ ok: true, ticket: 't2' }),
  });
  pool.addGateway({ id: 'gw-retry', name: 'R', url: 'http://127.0.0.1:18712' });
  await pool.connectGateway('gw-retry');
  assert.equal(h.created.length, 1);
  h.created[0].emitClose(1006, '');
  await flush();
  assert.equal(h.created.length, 2, 'should retry once with refreshed ticket t2');
  assert.ok(h.created[1].url.includes('t2'));

  // Second pre-open 1006 right after brand-new HTTP 200 ticket with healthy 200 /api/status -> WS_ORIGIN_REJECTED (VPS-1B-06 Path A2)
  h.created[1].emitClose(1006, '');
  await flush();
  assert.equal(pool.getSlot('gw-retry').phase, 'offline');
  assert.equal(pool.getSlot('gw-retry').handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
  assert.equal(
    pool.getHealthSummary().slots.find((g) => g.gatewayId === 'gw-retry')?.handshakeRejection?.diagnosticCode,
    'WS_ORIGIN_REJECTED',
  );
  pool.recordGatewayRestartCompleted('gw-retry');
  assert.equal(pool.getCapabilityStore().getProfile('gw-retry').rawVersion, null);
  pool.disconnectAll();

  // Pool: refreshWsTicket throws -> stops with authError
  const h2 = createSocketHarness();
  const pool2 = new GatewayConnectionPool({
    socketFactory: h2.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => ({ ok: true, ticket: 't1', authRequired: true }),
    inspectHandshakeRejection: async () => ({ ok: true, authRequired: true }),
    refreshWsTicket: async () => {
      throw new Error('network error');
    },
  });
  pool2.addGateway({ id: 'gw-throw', name: 'T', url: 'http://127.0.0.1:18712' });
  await pool2.connectGateway('gw-throw');
  h2.created[0].emitClose(4401, '');
  await flush();
  assert.equal(pool2.getSlot('gw-throw').authError, true);
  pool2.disconnectAll();
});

test('directoryPickerService & skillsCompat: remaining defensive branches', async () => {
  // supported with missing httpProxy
  const noProxy = await renameProjectDirectory('/opt/data/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
  });
  assert.equal(noProxy.ok, false);

  // supported returning SPA HTML, non-JSON, ok:false 501 JSON, ok:false generic, path outside lockedRoot, and generic throw
  const htmlRes = await renameProjectDirectory('/opt/data/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => '<!doctype html><html><body>SPA</body></html>' },
  });
  assert.equal(htmlRes.ok, false);

  const badRes = await renameProjectDirectory('/opt/data/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => 'not-json' },
  });
  assert.equal(badRes.ok, false);

  const soft501 = await renameProjectDirectory('/opt/data/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => ({ ok: false, status: 501, code: 'atomic_rename_unsupported', detail: 'no atomic' }) },
  });
  assert.equal(soft501.ok, false);
  if (!soft501.ok) assert.equal(soft501.code, 'FS_RENAME_DENIED');

  const softErr = await renameProjectDirectory('/opt/data/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => ({ ok: false, error: 'disk full' }) },
  });
  assert.equal(softErr.ok, false);

  const outside = await renameProjectDirectory('/opt/data/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    lockedRoot: '/opt/data',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => ({ ok: true, path: '/etc/passwd' }) },
  });
  assert.equal(outside.ok, false);
  if (!outside.ok) assert.equal(outside.error, 'PATH_OUTSIDE_LOCKED_ROOT');

  const genericThrow = await renameProjectDirectory('/opt/data/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    fsRenameCapability: 'supported',
    platformBridge: { httpProxy: async () => { throw { message: 'EIO' }; } },
  });
  assert.equal(genericThrow.ok, false);

  // skillsCompat branches
  const list = normalizeRestSkillsList(['  alpha  ', '', null, { slug: 'beta', description: 'B' }, { id: '' }]);
  assert.equal(list.length, 2);
  assert.equal(list[0].name, 'alpha');
  assert.equal(list[1].name, 'beta');
  assert.deepEqual(normalizeRestSkillsList(null), []);

  assert.equal(classifySkillsRestError({ statusCode: 409 }, '/api/skills/toggle', 'en').kind, 'skill-revoked');
  assert.equal(classifySkillsRestError('HTTP 400: {bad json} no longer sources skills from hub', '/api/skills/hub/search', 'en').kind, 'hub-source-deprecated');
  assert.equal(classifySkillsRestError('', '/api/skills/toggle', 'en').kind, 'other');

  assert.equal(classifySkillsRpcError(new Error('Skill revoked'), 'en').kind, 'skill-revoked');
  assert.equal(classifySkillsRpcError({ data: { reason: 'revoked' } }, 'en').kind, 'skill-revoked');
  assert.equal(classifySkillsRpcError({ data: { code: 'HUB_SOURCE_DEPRECATED' } }, 'en').kind, 'hub-source-deprecated');
  assert.equal(classifySkillsRpcError('plain error', 'en').kind, 'other');
  assert.equal(classifySkillsRpcError(null, 'en').kind, 'other');

  // parseGatewayReadyParams null / empty / skin_etag trim & blank / resumed_handshake non-boolean
  assert.equal(parseGatewayReadyParams(null).replayEpoch, null);
  const readyTrim = parseGatewayReadyParams({
    replay_epoch: 'ep-trim',
    skin_etag: '  etag-42  ',
    resumed_handshake: true,
  });
  assert.equal(readyTrim.skinEtag, 'etag-42');
  assert.equal(readyTrim.resumedHandshake, true);
  const readyBlank = parseGatewayReadyParams({
    replay_epoch: 'ep-blank',
    skin_etag: '   ',
    resumed_handshake: 'yes',
  });
  assert.equal(readyBlank.skinEtag, undefined);
  assert.equal(readyBlank.resumedHandshake, undefined);
});

test('GatewayConnectionPool: addGateway initializes capability context and mid-session 1006 after CONNECTED does not trigger handshake rejection', async () => {
  const created = [];
  const socketFactory = (url) => {
    const sock = {
      url,
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(raw) {
        const msg = JSON.parse(raw);
        if (msg.method === 'ping') {
          queueMicrotask(() => {
            sock.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }) });
          });
        }
      },
      close(code = 1000, reason = '') {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    created.push(sock);
    return sock;
  };

  let inspectCalls = 0;
  const pool = new GatewayConnectionPool({
    socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => ({
      ok: true,
      rawVersion: '1.1.2',
      version: '1.1.2',
      authRequired: false,
    }),
    inspectHandshakeRejection: async () => {
      inspectCalls += 1;
      return { ok: true, authRequired: false, privateLaunch: true };
    },
  });

  pool.addGateway({
    id: 'gw-init-cap',
    name: 'LoopbackInit',
    url: 'http://127.0.0.1:18712',
    installId: 'inst-seeded',
  });
  const initCap = pool.getCapabilityProfile('gw-init-cap');
  assert.equal(initCap.installId, 'inst-seeded');
  assert.equal(initCap.transportKind, 'direct-loopback');
  assert.match(initCap.clientInstanceId, /^cli-[1-9]\d*$/);

  await pool.connectGateway('gw-init-cap');
  assert.equal(created.length, 1);
  created[0].readyState = 1;
  created[0].onopen?.();
  await flush(12);
  assert.equal(pool.getSlot('gw-init-cap').connected, true);

  // Mid-session close 1006 after CONNECTED must NOT be treated as pre-accept handshake rejection
  created[0].readyState = 3;
  created[0].onclose?.({ code: 1006, reason: '' });
  await flush(12);
  assert.equal(inspectCalls, 0);
  assert.equal(pool.getSlot('gw-init-cap').handshakeRejection, undefined);
  pool.disconnectAll();
});

test('GatewayConnectionPool: wakeSlot returns reconnecting without opening extra socket while handshake inspection is pending', async () => {
  const h = createSocketHarness();
  let releaseInspect;
  let authCount = 0;
  const pool = new GatewayConnectionPool({
    socketFactory: h.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => {
      authCount += 1;
      return { ok: true, ticket: `t-${authCount}`, version: '1.1.2', authRequired: true, statusVerified: true };
    },
    inspectHandshakeRejection: async () =>
      await new Promise((resolve) => {
        releaseInspect = () => resolve({ ok: true, authRequired: true });
      }),
    refreshWsTicket: async () => ({ ok: true, ticket: 't-refreshed' }),
  });

  pool.addGateway({ id: 'gw-pending-wake', name: 'PendingWake', url: 'https://pw.example' });
  await pool.connectGateway('gw-pending-wake');
  assert.equal(h.created.length, 1);

  h.created[0].emitClose(1006, '');
  await flush(4);
  const pendingSlot = pool.getSlot('gw-pending-wake');
  let probeOrWakeCalls = 0;
  const origProbeOrWake = pendingSlot.client.probeOrWake.bind(pendingSlot.client);
  pendingSlot.client.probeOrWake = (...a) => {
    probeOrWakeCalls += 1;
    return origProbeOrWake(...a);
  };
  const wakeRes = await pool.wakeSlot('gw-pending-wake', 'online');
  assert.equal(wakeRes, 'reconnecting');
  assert.equal(probeOrWakeCalls, 0);
  assert.equal(authCount, 1);
  assert.equal(h.created.length, 1);

  releaseInspect();
  await flush(12);
  assert.equal(h.created.length, 2);
  pool.disconnectAll();
});
