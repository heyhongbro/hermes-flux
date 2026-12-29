/**
 * Subtask 1B Round 4 regression tests — Core explicit null version clearing, synchronous 4403 latch,
 * pending handshake wake serialization, restart snapshot invalidation, HTTP 403 ticket refresh,
 * non-501 JSON / error marker guard, address/path sanitization, and semver 5-point/prerelease bounds
 * (Codex R3 P1-3, P1-4, P1-5, P2-2, P2-3 + Test-Case Review P1-GAP-03, P2-01, P2-05)
 * (packages/core/__tests__/gateway/compat-1b-round4-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GatewayConnectionPool,
  classifySkillsRpcError,
  classifyWsHandshakeRejection,
  compareGatewaySemver,
  createGatewayCapabilityStore,
  mergeGatewayStatusSnapshots,
  parseGatewayStatusSnapshot,
  refreshAuthenticatedGatewayStatus,
  renameProjectDirectory,
  sanitizeCapabilityNoticeText,
} from '../../dist/index.js';

function createSocketHarness() {
  const created = [];
  const socketFactory = (url) => {
    const s = {
      url,
      readyState: 0,
      closed: false,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      sent: [],
      send(raw) {
        this.sent.push(raw);
        if (this._onSend) this._onSend(raw);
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
      emitMessage(obj) {
        this.onmessage?.({ data: JSON.stringify(obj) });
      },
      emitClose(code, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    created.push(s);
    return s;
  };
  return { created, socketFactory };
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

test('Codex P1-3: explicit version:null clears pre-login 0.22.5 in parse/merge/refresh and NEVER authorizes legacy shell rename', async () => {
  const pre = parseGatewayStatusSnapshot({ auth_required: true, version: '0.22.5' });
  const postCleared = parseGatewayStatusSnapshot({
    auth_required: true,
    version: null,
    install_id: 'inst-0225',
  });
  assert.equal(postCleared.versionExplicitlyCleared, true);

  const merged = mergeGatewayStatusSnapshots(pre, { ...postCleared, statusVerified: true });
  assert.equal(merged.rawVersion, null, 'explicit post-login version:null MUST clear pre-login 0.22.5');
  assert.equal(merged.version, undefined);
  assert.equal(merged.versionSource, 'fallback');
  assert.equal(merged.installId, 'inst-0225');
  assert.equal(merged.statusVerified, true);

  // Positive control: omitted version key in post-login still inherits pre-login version
  const postOmitted = parseGatewayStatusSnapshot({ auth_required: true, install_id: 'inst-0225' });
  const mergedOmitted = mergeGatewayStatusSnapshots(pre, { ...postOmitted, statusVerified: true });
  assert.equal(mergedOmitted.rawVersion, '0.22.5');

  // refreshAuthenticatedGatewayStatus with explicit { auth_required: true, version: null } (uncredible) must also revoke pre-login version
  const refreshedUncredible = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin: pre,
    fetchStatus: async () => ({
      ok: true,
      json: async () => ({ auth_required: true, version: null }),
    }),
  });
  assert.equal(
    refreshedUncredible.rawVersion,
    null,
    'explicit version:null must revoke pre-login 0.22.5 even when payload lacks other credible fields',
  );

  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-null', {
    rawVersion: merged.rawVersion,
    versionSource: merged.versionSource,
    installId: merged.installId,
    authRequired: merged.authRequired,
    verified: merged.statusVerified,
    profile: 'default',
  });
  assert.equal(store.getProfileCapabilities('gw-null', 'default').fsRename, 'unknown');
});

test('Codex P1-4 + P1-5 + P1-GAP-03: synchronous 4403 latch, serialized pending inspection wake, restart-bound snapshot invalidation, and ticketRefreshStatus 403', async () => {
  // 1. Synchronous 4403 latch BEFORE any await blocks concurrent wakeSlot('online')
  {
    const h = createSocketHarness();
    let authCalls = 0;
    let inspectCalls = 0;
    const pool = new GatewayConnectionPool({
      socketFactory: h.socketFactory,
      enableHeartbeat: false,
      enableLifecycleWake: false,
      enableColdStartRetry: false,
      authenticateGateway: async () => {
        authCalls += 1;
        return { ok: true, ticket: `tk-${authCalls}`, authRequired: true, statusVerified: true, rawVersion: '1.1.2' };
      },
      inspectHandshakeRejection: async () => {
        inspectCalls += 1;
        return await new Promise(() => {}); // deliberately never resolves
      },
    });
    pool.addGateway({ id: 'gw-4403', name: 'Origin', url: 'https://origin-sync.example' });
    await pool.connectGateway('gw-4403');
    assert.equal(h.created.length, 1);

    h.created[0].emitClose(4403, 'Origin rejected');
    // Immediately (synchronously, zero await) fire wakeSlot('online')
    const wakeRes = await pool.wakeSlot('gw-4403', 'online');
    assert.equal(wakeRes, 'disconnected', '4403 must latch synchronously before wakeSlot');
    assert.equal(pool.getSlot('gw-4403').handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
    assert.equal(authCalls, 1);
    assert.equal(h.created.length, 1);
    assert.equal(inspectCalls, 0);
    pool.disconnectAll();
  }

  // 2. Held inspection on pre-open 1006 suppresses concurrent wakeSlot('online')
  {
    const h = createSocketHarness();
    let authCalls = 0;
    let ticketCalls = 0;
    let releaseInspect;
    const pool = new GatewayConnectionPool({
      socketFactory: h.socketFactory,
      enableHeartbeat: false,
      enableLifecycleWake: false,
      enableColdStartRetry: false,
      authenticateGateway: async () => {
        authCalls += 1;
        return { ok: true, ticket: `tk-a-${authCalls}`, authRequired: true, statusVerified: true, rawVersion: '1.1.2' };
      },
      inspectHandshakeRejection: async () =>
        await new Promise((resolve) => {
          releaseInspect = () => resolve({ ok: false, status: 500, errorMessage: 'HTTP 500' });
        }),
      refreshWsTicket: async () => {
        ticketCalls += 1;
        return { ok: true, status: 200, ticket: `tk-r-${ticketCalls}` };
      },
    });
    pool.addGateway({ id: 'gw-hold', name: 'Hold', url: 'https://hold.example' });
    await pool.connectGateway('gw-hold');
    assert.equal(h.created.length, 1);

    h.created[0].emitClose(1006, '');
    await flushMicrotasks(2);
    // Fire concurrent online wake while inspection is pending
    const wakeDuringInspect = await pool.wakeSlot('gw-hold', 'online');
    assert.equal(wakeDuringInspect, 'reconnecting');
    assert.equal(authCalls, 1, 'online wake during pending inspection MUST NOT trigger 2nd auth');
    assert.equal(h.created.length, 1, 'online wake during pending inspection MUST NOT open 2nd socket');

    releaseInspect();
    await flushMicrotasks();
    assert.equal(authCalls, 1);
    assert.equal(ticketCalls, 1);
    assert.equal(h.created.length, 2);
    pool.disconnectAll();
  }

  // 3. Direct store.recordGatewayRestartCompleted invalidates cached lastVerifiedStatusSnapshot before 1006 retry
  {
    const h = createSocketHarness();
    const pool = new GatewayConnectionPool({
      socketFactory: h.socketFactory,
      enableHeartbeat: false,
      enableLifecycleWake: false,
      enableColdStartRetry: false,
      authenticateGateway: async () => ({
        ok: true,
        ticket: 'tk-leg-1',
        authRequired: true,
        statusVerified: true,
        rawVersion: '0.22.5',
      }),
      inspectHandshakeRejection: async () => ({ ok: false, status: 500, errorMessage: 'HTTP 500' }),
      refreshWsTicket: async () => ({ ok: true, status: 200, ticket: 'tk-leg-2' }),
    });
    pool.addGateway({ id: 'gw-restart-leg', name: 'Leg', url: 'https://leg-restart.example' });
    await pool.connectGateway('gw-restart-leg');
    assert.equal(
      pool.getCapabilityStore().getProfileCapabilities('gw-restart-leg', 'default').fsRename,
      'legacy',
    );

    // Direct store restart invalidation (as pluginUpdateSummaryHelper used to do)
    pool.getCapabilityStore().recordGatewayRestartCompleted('gw-restart-leg');
    assert.equal(
      pool.getCapabilityStore().getProfileCapabilities('gw-restart-leg', 'default').fsRename,
      'unknown',
    );

    // Pre-open 1006 -> failed 500 inspect -> ticket refresh succeeds -> socket 2 connects
    h.created[0].emitClose(1006, '');
    await flushMicrotasks();
    assert.equal(h.created.length, 2);
    const s2 = h.created[1];
    s2._onSend = (raw) => {
      const m = JSON.parse(raw);
      if (m.method === 'ping' && m.id != null) {
        s2.emitMessage({ jsonrpc: '2.0', id: m.id, result: { pong: true } });
      }
    };
    s2.emitOpen();
    await flushMicrotasks();

    assert.equal(pool.getSlot('gw-restart-leg').connected, true);
    assert.equal(
      pool.getCapabilityStore().getProfile('gw-restart-leg').statusVerified,
      false,
      'pre-restart cached snapshot MUST NOT resurrect after direct store restart invalidation',
    );
    assert.equal(
      pool.getCapabilityStore().getProfileCapabilities('gw-restart-leg', 'default').fsRename,
      'unknown',
      'pre-restart 0.22.5 legacy MUST NOT resurrect after restart',
    );
    pool.disconnectAll();
  }

  // 4. Test-Case Review P1-GAP-03: ticketRefreshStatus === 403 halts auto-reconnect & prompts re-login
  {
    const dec403 = classifyWsHandshakeRejection({
      close: { code: 1006, wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
      statusProbe: { ok: true, authRequired: true },
      priorRetryCount: 0,
      ticketRefreshStatus: 403,
    });
    assert.equal(dec403.shouldStopAutoReconnect, true);
    assert.equal(dec403.shouldPromptReLogin, true);
    assert.equal(dec403.diagnosticCode, 'WS_TICKET_REFRESH_REJECTED');

    const h = createSocketHarness();
    const pool = new GatewayConnectionPool({
      socketFactory: h.socketFactory,
      enableHeartbeat: false,
      enableLifecycleWake: false,
      enableColdStartRetry: false,
      authenticateGateway: async () => ({ ok: true, ticket: 'tk-403', authRequired: true }),
      inspectHandshakeRejection: async () => ({ ok: true, authRequired: true }),
      refreshWsTicket: async () => ({ ok: false, status: 403, message: 'HTTP 403 Forbidden' }),
    });
    pool.addGateway({ id: 'gw-403-tkt', name: 'T403', url: 'https://t403.example' });
    await pool.connectGateway('gw-403-tkt');
    h.created[0].emitClose(1006, '');
    await flushMicrotasks();
    assert.equal(pool.getSlot('gw-403-tkt').phase, 'offline');
    assert.equal(pool.getSlot('gw-403-tkt').authError, true);
    assert.equal(
      pool.getSlot('gw-403-tkt').handshakeRejection?.diagnosticCode,
      'WS_TICKET_REFRESH_REJECTED',
    );
    pool.disconnectAll();
  }
});

test('Codex P2-2: resolved HTTP 200 with conflicting status:404 or missing 501 NEVER manufactures 501 denied, and bridge error ignores non-HTTP numbers', async () => {
  let capUpdates = 0;
  const res200With404 = await renameProjectDirectory('/srv/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    profile: 'default',
    fsRenameCapability: 'supported',
    platformBridge: {
      httpProxy: async () => ({ ok: false, status: 404, code: 'atomic_rename_unsupported', detail: 'not found' }),
    },
    onFsRenameCapabilityUpdate: () => {
      capUpdates += 1;
    },
  });
  assert.equal(res200With404.ok, false);
  assert.equal(capUpdates, 0, 'HTTP 200 { status: 404 } must NEVER mark fsRename denied');
  assert.notEqual(res200With404.status, 501);
  assert.notEqual(res200With404.code, 'FS_RENAME_DENIED');

  const resNonHttpNumber = await renameProjectDirectory('/srv/ws/a', 'b', {
    gatewayUrl: 'https://gw.example',
    profile: 'default',
    fsRenameCapability: 'supported',
    platformBridge: {
      httpProxy: async () => {
        throw new Error('upstream room 501 atomic_rename_unsupported');
      },
    },
    onFsRenameCapabilityUpdate: () => {
      capUpdates += 1;
    },
  });
  assert.equal(resNonHttpNumber.ok, false);
  assert.equal(capUpdates, 0, 'bare number 501 without explicit HTTP status marker must NOT mark denied');
  assert.notEqual(resNonHttpNumber.code, 'FS_RENAME_DENIED');
});

test('Codex P2-3 + P2-05: sanitizeCapabilityNoticeText strips label-adjacent IPv6, zone IPv6, localhost:port, wss://, general POSIX paths, and Windows paths while keeping 1.1.2', () => {
  const cases = [
    { input: 'Revoked ip:2001:db8::1', forbidden: ['2001:db8::1', 'ip:'] },
    { input: 'Revoked by localhost:9119', forbidden: ['localhost', '9119'] },
    { input: 'Revoked by localhost:18712/api/ws', forbidden: ['localhost', '18712'] },
    { input: 'Revoked by /data/user/0/skills', forbidden: ['/data/user/0/skills'] },
    { input: 'Blocked at [fe80::1%eth0]:9119', forbidden: ['fe80', 'eth0', '9119'] },
    { input: 'Failed at C:\\Users\\alice\\skills\\bad', forbidden: ['C:\\Users', 'alice'] },
    { input: 'Socket wss://secret.internal:9119/api/ws dropped', forbidden: ['wss://', 'secret.internal'] },
  ];
  for (const c of cases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(!cleaned.includes(bad), `leaked "${bad}" in "${cleaned}" from "${c.input}"`);
    }
    for (const lang of ['zh', 'en']) {
      const rpc = classifySkillsRpcError({ code: -32000, message: c.input }, lang);
      for (const bad of c.forbidden) {
        assert.ok(!rpc.userMessage.includes(bad), `${lang} RPC leaked "${bad}": ${rpc.userMessage}`);
      }
    }
  }
  assert.ok(sanitizeCapabilityNoticeText('Requires 1.1.2 gateway').includes('1.1.2'));
});

test('Test-Case Review P2-01: compareGatewaySemver prerelease ordering and 5-point version boundaries', () => {
  // Prerelease strictly lower than release
  assert.equal(compareGatewaySemver('1.1.0-alpha.1', '1.1.0'), -1);
  assert.equal(compareGatewaySemver('1.1.0', '1.1.0-alpha.1'), 1);
  assert.equal(compareGatewaySemver('1.1.0-alpha.1', '1.1.0-beta.1'), -1);
  assert.equal(compareGatewaySemver('1.1.0-rc.2', '1.1.0-rc.10'), -1);

  // 5-point boundaries: 0.21.6, 1.0.7, 1.1.0, 1.1.2, plus empty/whitespace
  assert.equal(compareGatewaySemver('0.21.5', '0.21.6'), -1);
  assert.equal(compareGatewaySemver('0.21.6', '0.21.6'), 0);
  assert.equal(compareGatewaySemver('1.0.6', '1.0.7'), -1);
  assert.equal(compareGatewaySemver('1.0.7', '1.0.7'), 0);
  assert.equal(compareGatewaySemver('1.1.0', '1.1.0'), 0);
  assert.equal(compareGatewaySemver('1.1.1', '1.1.2'), -1);
  assert.equal(compareGatewaySemver('1.1.2', '1.1.2'), 0);
  assert.equal(compareGatewaySemver('1.1.3', '1.1.2'), 1);
  assert.equal(compareGatewaySemver('2.0.0', '1.1.2'), 1);
  assert.equal(compareGatewaySemver('', '1.0.7'), null);
  assert.equal(compareGatewaySemver('   ', '1.0.7'), null);
});
