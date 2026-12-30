/**
 * Real RelayTunnelClient execution (3-arg fetch, mandatory distinct fresh POP + WS tickets on v1.1.2)
 * and 1B GatewayCapabilityStore Part A (transport-switch) & Part B (pure version-only downgrade).
 * (scripts/e2e/compat-matrix/relay-session.mjs)
 */

import assert from 'node:assert/strict';
import { MatrixConfigError, validateStrictUrl } from './config.mjs';

function decodeKeyBytes(raw, expectedLen, fieldName) {
  if (raw instanceof Uint8Array) {
    if (expectedLen && raw.length !== expectedLen) throw new MatrixConfigError(`Invalid byte length for ${fieldName}`, 'INVALID_RELAY_SESSION');
    if (!expectedLen && raw.length === 0) throw new MatrixConfigError(`Empty bytes for ${fieldName}`, 'INVALID_RELAY_SESSION');
    return raw;
  }
  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str) throw new MatrixConfigError(`Missing required Relay session field ${fieldName}`, 'MISSING_RELAY_SESSION');
  const buf = /^[0-9a-f]+$/i.test(str) && str.length % 2 === 0 ? Buffer.from(str, 'hex') : Buffer.from(str, 'base64');
  if (expectedLen && buf.length !== expectedLen) throw new MatrixConfigError(`Invalid decoded length for ${fieldName}`, 'INVALID_RELAY_SESSION');
  if (!expectedLen && buf.length === 0) throw new MatrixConfigError(`Empty decoded bytes for ${fieldName}`, 'INVALID_RELAY_SESSION');
  return new Uint8Array(buf);
}

/** Validate and resolve per-version RelayClientSessionConfig inputs (exits 2 if malformed/missing). */
export function resolveRelaySessionForVersion(version, relayConfig) {
  const sessions = relayConfig?.sessions;
  const entry = sessions && typeof sessions === 'object' ? (sessions[version] ?? sessions.default ?? null) : null;
  if (!entry || typeof entry !== 'object') {
    throw new MatrixConfigError(`Missing Relay session provisioning entry for ${version}`, 'MISSING_RELAY_SESSION');
  }
  const instanceId = typeof entry.instanceId === 'string' ? entry.instanceId.trim() : '';
  if (!instanceId) throw new MatrixConfigError(`Missing instanceId in Relay session for ${version}`, 'MISSING_RELAY_SESSION');
  const popWsUrlRaw = typeof entry.popWsUrl === 'string' && entry.popWsUrl.trim() ? entry.popWsUrl.trim() : relayConfig.relayPopUrl;
  const popWsUrl = validateStrictUrl(popWsUrlRaw || '', ['ws:', 'wss:'], `Relay popWsUrl (${version})`, 'INVALID_RELAY_POP_URL');

  const clientPrivKey = decodeKeyBytes(entry.clientPrivKeyHex ?? entry.clientPrivKey, 32, 'clientPrivKey');
  const clientPubKey = decodeKeyBytes(entry.clientPubKeyHex ?? entry.clientPubKey, 32, 'clientPubKey');
  const gwPubKey = decodeKeyBytes(entry.gwPubKeyHex ?? entry.gwPubKey, 32, 'gwPubKey');
  const ticketMintUrlRaw = typeof entry.ticketMintUrl === 'string' ? entry.ticketMintUrl.trim() : '';
  const ticketMintUrl = ticketMintUrlRaw
    ? validateStrictUrl(ticketMintUrlRaw, ['http:', 'https:'], `Relay ticketMintUrl (${version})`, 'INVALID_RELAY_SESSION')
    : '';
  const staticTicketRaw = entry.popTicketBase64 ?? entry.popTicketHex ?? entry.popTicket ?? '';
  const reconnectTicketRaw = entry.reconnectPopTicketBase64 ?? entry.reconnectPopTicketHex ?? entry.reconnectPopTicket ?? '';
  const ticketQueue = Array.isArray(entry.popTickets)
    ? entry.popTickets.map((t, idx) => decodeKeyBytes(t, 0, `popTickets[${idx}]`))
    : staticTicketRaw
      ? [decodeKeyBytes(staticTicketRaw, 0, 'popTicket'), ...(reconnectTicketRaw ? [decodeKeyBytes(reconnectTicketRaw, 0, 'reconnectPopTicket')] : [])]
      : [];

  if (!ticketMintUrl && ticketQueue.length === 0) {
    throw new MatrixConfigError(`Relay session for ${version} requires ticketMintUrl, popTickets[], or popTicket`, 'MISSING_RELAY_SESSION');
  }
  // v1.1.2 reconnect MUST have either a mint endpoint or >=2 distinct non-empty POP tickets upfront!
  if (version === 'v1.1.2' && !ticketMintUrl) {
    if (ticketQueue.length < 2) {
      throw new MatrixConfigError(
        'v1.1.2 Relay session requires ticketMintUrl or two distinct POP tickets (popTickets[0..1] or popTicket + reconnectPopTicket)',
        'INSUFFICIENT_POP_TICKETS',
      );
    }
    const hex0 = Buffer.from(ticketQueue[0]).toString('hex');
    const hex1 = Buffer.from(ticketQueue[1]).toString('hex');
    if (hex0 === hex1) {
      throw new MatrixConfigError('v1.1.2 Relay session initial and reconnect POP tickets must be distinct', 'DUPLICATE_POP_TICKETS');
    }
  }

  let mintCount = 0;
  const remainingQueue = [...ticketQueue];
  const mintPopTicket = async () => {
    mintCount += 1;
    if (ticketMintUrl) {
      const res = await fetch(ticketMintUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ instanceId, version, attempt: mintCount }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`POP ticket mint failed with HTTP ${res.status}`);
      const json = await res.json();
      return decodeKeyBytes(json.popTicketBase64 ?? json.popTicketHex ?? json.ticket, 0, 'mintedPopTicket');
    }
    if (remainingQueue.length === 0) {
      throw new Error(`No remaining POP ticket for ${version} attempt ${mintCount}`);
    }
    return remainingQueue.shift();
  };

  return { instanceId, popWsUrl, clientPrivKey, clientPubKey, gwPubKey, mintPopTicket };
}

function openRelayRpcSession(client, wsTicket, version, deadlineMs) {
  const sock = client.openRpcSocket('/api/ws', `ticket=${encodeURIComponent(wsTicket)}`);
  const pending = new Map();
  let resolveReady;
  const readyPromise = new Promise((resolve, reject) => {
    resolveReady = resolve;
    const timer = setTimeout(() => reject(new Error(`Relay WS gateway.ready timed out (${deadlineMs}ms)`)), deadlineMs);
    timer.unref?.();
    sock.onerror = () => { clearTimeout(timer); reject(new Error(`Relay WS socket error on ${version}`)); };
    sock.onclose = () => { clearTimeout(timer); reject(new Error(`Relay WS closed before gateway.ready on ${version}`)); };
    sock.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      // gate-degrade: skip non-JSON frames while awaiting gateway.ready
      } catch {
        return;
      }
      const readyPayload =
        msg.method === 'gateway.ready' && msg.params && typeof msg.params === 'object'
          ? msg.params
          : msg.method === 'event' && msg.params && typeof msg.params === 'object' && msg.params.type === 'gateway.ready' && msg.params.payload && typeof msg.params.payload === 'object'
            ? msg.params.payload
            : null;
      if (readyPayload) {
        clearTimeout(timer);
        sock.onerror = null;
        sock.onclose = null;
        resolveReady(readyPayload);
        return;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve: resRpc } = pending.get(msg.id);
        pending.delete(msg.id);
        resRpc(msg);
      }
    };
  });
  const rpcCall = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Relay RPC ${method} timed out`)); }, deadlineMs);
      timer.unref?.();
      pending.set(id, { resolve: (val) => { clearTimeout(timer); resolve(val); } });
      sock.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
  return { sock, readyPromise, rpcCall };
}

async function emitGapEventsViaConfig({ resumeSessionId, gapEventsUrl, onEmitGapEvents, version, deadlineMs }) {
  if (typeof onEmitGapEvents === 'function') {
    const res = await onEmitGapEvents(resumeSessionId);
    const seqs = Array.isArray(res) ? res : [2, 3];
    assert.ok(seqs.length > 0, 'Gap event producer must emit at least one event');
    return seqs;
  }
  if (!gapEventsUrl) throw new Error(`Missing awaitable gap event producer for ${version} reconnect resume`);
  const safeUrl = validateStrictUrl(gapEventsUrl, ['http:', 'https:'], 'fixtures.resume.gapEventsUrl', 'INVALID_FIXTURE_URL');
  const res = await fetch(safeUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: resumeSessionId, version }),
    signal: AbortSignal.timeout(deadlineMs),
  });
  assert.equal(res.status, 200, `Gap event producer returned HTTP ${res.status}`);
  const json = await res.json();
  assert.ok(Array.isArray(json?.expectedSeqs) && json.expectedSeqs.length > 0, 'Gap event producer must return non-empty expectedSeqs');
  return json.expectedSeqs;
}

async function authenticateRelayClient(client, { version, username, password, deadlineMs }) {
  const statusRes = await client.fetch('/api/status', '', { method: 'GET', signal: AbortSignal.timeout(deadlineMs) });
  assert.equal(statusRes.status, 200, `Relay /api/status failed on ${version}: HTTP ${statusRes.status}`);

  const loginRes = await client.fetch('/auth/password-login', '', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password, provider: 'basic' }),
    signal: AbortSignal.timeout(deadlineMs),
  });
  assert.equal(loginRes.status, 200, `Relay password-login failed on ${version}: HTTP ${loginRes.status}`);
  const leakedCookies = typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
  assert.equal(leakedCookies.length, 0, 'Relay tunnel must not forward raw Set-Cookie to client');

  const authStatusRes = await client.fetch('/api/status', '', { method: 'GET', signal: AbortSignal.timeout(deadlineMs) });
  assert.equal(authStatusRes.status, 200, `Relay authed /api/status failed on ${version}: HTTP ${authStatusRes.status}`);
  const authStatus = await authStatusRes.json();
  assert.ok(Boolean(authStatus?.install_id), `Relay verified /api/status missing install_id on ${version}`);

  const ticketRes = await client.fetch('/api/auth/ws-ticket', '', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(deadlineMs),
  });
  assert.equal(ticketRes.status, 200, `Relay ws-ticket failed on ${version}: HTTP ${ticketRes.status}`);
  const ticketJson = await ticketRes.json();
  assert.ok(typeof ticketJson?.ticket === 'string' && ticketJson.ticket.length > 0);
  return { authStatus, wsTicket: ticketJson.ticket };
}

/**
 * Execute real RelayTunnelClient traffic using exact 3-arg fetch(path, query, init),
 * and on v1.1.2 perform real disconnect + mandatory distinct fresh POP & WS ticket reconnect resume.
 */
export async function runRelayPathProbe({
  version,
  relaySession,
  username,
  password,
  modules,
  fixtures = {},
  onEmitGapEvents,
  deadlineMs = 15_000,
  transportFactory,
}) {
  const popTicket1 = await relaySession.mintPopTicket();
  const makeClient = (popTicket) =>
    new modules.core.RelayTunnelClient({
      instanceId: relaySession.instanceId,
      popWsUrl: relaySession.popWsUrl,
      popTicket,
      clientPrivKey: relaySession.clientPrivKey,
      clientPubKey: relaySession.clientPubKey,
      gwPubKey: relaySession.gwPubKey,
      ...(transportFactory ? { transportFactory } : {}),
    });

  let popMintCount = 1;
  let wsMintCount = 0;
  let authStatus = null;
  let readyPayload1 = null;
  let wsTicket1 = '';
  const client1 = makeClient(popTicket1);
  try {
    const first = await authenticateRelayClient(client1, { version, username, password, deadlineMs });
    authStatus = first.authStatus;
    wsTicket1 = first.wsTicket;
    wsMintCount += 1;
    const rpc1 = openRelayRpcSession(client1, wsTicket1, version, deadlineMs);
    readyPayload1 = await rpc1.readyPromise;
    rpc1.sock.close();
  } finally {
    client1.dispose();
  }

  let resumedSeqs = [];
  if (version === 'v1.1.2') {
    const resumeSessionId = typeof fixtures?.resume?.sessionId === 'string' ? fixtures.resume.sessionId.trim() : '';
    assert.ok(resumeSessionId, 'v1.1.2 Relay reconnect resume requires fixtures.resume.sessionId');
    assert.ok(typeof modules.desktop?.createRelaySessionResumeCoordinator === 'function', 'Missing createRelaySessionResumeCoordinator');
    const expectedSeqs = await emitGapEventsViaConfig({
      resumeSessionId,
      gapEventsUrl: fixtures?.resume?.gapEventsUrl,
      onEmitGapEvents,
      version,
      deadlineMs,
    });
    const popTicket2 = await relaySession.mintPopTicket();
    popMintCount += 1;
    assert.notEqual(
      Buffer.from(popTicket2).toString('hex'),
      Buffer.from(popTicket1).toString('hex'),
      'Relay reconnect MUST receive a distinct fresh POP ticket',
    );
    const client2 = makeClient(popTicket2);
    try {
      const second = await authenticateRelayClient(client2, { version, username, password, deadlineMs });
      wsMintCount += 1;
      assert.notEqual(second.wsTicket, wsTicket1, 'Relay reconnect must use a fresh WS ticket');
      const rpc2 = openRelayRpcSession(client2, second.wsTicket, version, deadlineMs);
      await rpc2.readyPromise;
      const coord = modules.desktop.createRelaySessionResumeCoordinator({
        getGatewayUrl: () => `https://${relaySession.instanceId}.relay.hermes.internal`,
        getActiveSessionId: () => resumeSessionId,
        getClient: () => ({
          async fetchSessionEventsSince({ sessionId, cursor }) {
            const resp = await rpc2.rpcCall(40 + cursor, 'session.events.since', { session_id: sessionId, last_sequence: cursor });
            return { events: resp.result?.events ?? [] };
          },
        }),
      });
      const baselineSeq = Math.max(0, Math.min(...expectedSeqs) - 1);
      if (baselineSeq > 0) coord.recordEvent(resumeSessionId, { seq: baselineSeq, eventId: `ev-${baselineSeq}`, kind: 'message.delta', payload: { text: 'baseline' } });
      const merged = await coord.resumeIfRelayReconnected(resumeSessionId);
      rpc2.sock.close();
      assert.ok(Array.isArray(merged) && merged.length >= expectedSeqs.length, 'Relay reconnect resume returned empty or truncated sequence');
      resumedSeqs = merged.map((e) => e.seq);
      for (let i = 1; i < resumedSeqs.length; i += 1) assert.ok(resumedSeqs[i] > resumedSeqs[i - 1], 'Resumed seq must be strictly ascending');
      for (const reqSeq of expectedSeqs) assert.ok(resumedSeqs.includes(reqSeq), `Relay reconnect resume missing expected seq ${reqSeq}`);
    } finally {
      client2.dispose();
    }
  }

  return {
    ok: true,
    version,
    instanceId: relaySession.instanceId,
    installIdPresent: Boolean(authStatus?.install_id),
    leakedRawSetCookies: 0,
    wsReadyReceived: Boolean(readyPayload1),
    popMintCount,
    wsMintCount,
    resumedSeqs,
  };
}

function assertCapturedSnapshot(snap, label) {
  assert.ok(snap && typeof snap === 'object', `${label}: captured status snapshot required`);
  assert.ok(typeof snap.rawVersion === 'string' && snap.rawVersion.length > 0, `${label}: real rawVersion required`);
  assert.equal(snap.statusVerified, true, `${label}: authenticated statusVerified must be true`);
  assert.ok(typeof snap.installId === 'string' && snap.installId.length > 0, `${label}: real installId required`);
}

/**
 * Verify 1B GatewayCapabilityStore invariants using REAL captured authenticated snapshots,
 * aligning verbatim with 1B capabilities.ts:583-585,627-634,1029-1038 (negativeCache stores
 * error reason 'unknown method', while features.groupWorkspace stores 'unsupported').
 */
export function runCapabilityStoreChecks({
  capabilityStore,
  gatewayId = 'gw-compat-1d',
  v112Snapshot,
  v0225Snapshot = null,
  triggerTransportSwitch,
}) {
  assertCapturedSnapshot(v112Snapshot, 'v1.1.2');
  const v112Meta = v112Snapshot.statusMetadata ?? {};
  const v112Ready = v112Snapshot.readyCapabilities ?? {};

  capabilityStore.invalidateGateway(gatewayId, 'manual', {
    clientInstanceId: 'client-part-a',
    socketGeneration: 1,
    transportKind: 'direct-remote',
    rawVersion: v112Snapshot.rawVersion,
    installId: v112Snapshot.installId,
  });
  capabilityStore.applyStatusSnapshot(gatewayId, {
    rawVersion: v112Snapshot.rawVersion,
    versionSource: v112Snapshot.versionSource ?? 'status',
    installId: v112Snapshot.installId,
    verified: v112Snapshot.statusVerified,
    fsRename: v112Meta.fsRename,
    configUnset: v112Meta.configUnset,
    transportKind: 'direct-remote',
    clientInstanceId: 'client-part-a',
    socketGeneration: 1,
  });
  if (typeof capabilityStore.applyGatewayReady === 'function') {
    capabilityStore.applyGatewayReady(gatewayId, {
      clientInstanceId: 'client-part-a',
      socketGeneration: 1,
      replayEpoch: v112Ready.replayEpoch ?? null,
      replayPaging: v112Ready.replayPaging === true,
      resumedHandshake: v112Ready.resumedHandshake === true,
      replySurface: v112Ready.replySurface === true,
      hudOrigin: v112Ready.hudOrigin === true,
      heartbeat: v112Ready.heartbeat === true,
      changeEvents: v112Ready.changeEvents === true,
      sessionAuthority: v112Ready.sessionAuthority === true,
    });
  }
  assert.equal(capabilityStore.getProfileCapabilities(gatewayId, 'default').fsRename, 'supported', 'Part A pre-switch fsRename must be supported');
  if (typeof capabilityStore.applyGatewayReady === 'function') {
    assert.equal(capabilityStore.getProfile(gatewayId).transport.replayPaging, true, 'Part A pre-switch replayPaging must be true');
  }
  const fenceDirect = capabilityStore.captureWriteFence(gatewayId, 'default');
  assert.equal(
    capabilityStore.recordProbeResult(fenceDirect, {
      capability: 'groupWorkspace',
      ok: false,
      error: { rpcCode: -32601, source: 'gateway', message: 'unknown method' },
    }),
    true,
  );
  const preSwitchProfile = capabilityStore.getProfile(gatewayId);
  assert.equal(preSwitchProfile.negativeCache.groupWorkspace, 'unknown method', 'Part A negativeCache must store exact error reason');
  assert.equal(preSwitchProfile.features.groupWorkspace, 'unsupported', 'Part A features.groupWorkspace must be unsupported');

  const invBeforeSwitch = capabilityStore.getInvalidationVersion(gatewayId);
  if (typeof triggerTransportSwitch === 'function') {
    triggerTransportSwitch({ gatewayId, nextTransportKind: 'relay', nextSocketGeneration: 2, v112Snapshot });
  } else {
    capabilityStore.applyStatusSnapshot(gatewayId, {
      rawVersion: v112Snapshot.rawVersion,
      versionSource: v112Snapshot.versionSource ?? 'status',
      installId: v112Snapshot.installId,
      verified: v112Snapshot.statusVerified,
      fsRename: v112Meta.fsRename,
      configUnset: v112Meta.configUnset,
      transportKind: 'relay',
      clientInstanceId: 'client-part-a',
      socketGeneration: 2,
    });
  }
  const afterSwitch = capabilityStore.getProfile(gatewayId);
  assert.ok(afterSwitch.invalidationVersion > invBeforeSwitch, 'Part A transport-switch must increment invalidationVersion');
  assert.deepEqual(afterSwitch.negativeCache, {}, 'Part A transport-switch must clear negativeCache');
  assert.equal(afterSwitch.features.groupWorkspace, 'unknown', 'Part A transport-switch must reset features.groupWorkspace');
  assert.equal(capabilityStore.isFenceValid(fenceDirect), false, 'Part A stale direct fence must be invalid');
  assert.equal(capabilityStore.recordProbeResult(fenceDirect, { capability: 'foldedHello', ok: true }), false, 'Part A stale direct write must be rejected');
  assert.equal(afterSwitch.transport.relayAllowsNativeAuth, false);
  assert.equal(afterSwitch.transport.relayAllowsPluginWs, false);

  if (!v0225Snapshot) {
    return { partATransportSwitchOk: true, partBVersionOnlyDowngradeOk: null, crossVersionVerified: false, partBFsRename: null };
  }

  assertCapturedSnapshot(v0225Snapshot, 'v0.22.5');
  const v0225Meta = v0225Snapshot.statusMetadata ?? {};
  const fixedCtx = { clientInstanceId: 'client-part-b-fixed', socketGeneration: 7, transportKind: 'relay', installId: v112Snapshot.installId };
  capabilityStore.invalidateGateway(gatewayId, 'manual', { ...fixedCtx, rawVersion: v112Snapshot.rawVersion });
  capabilityStore.applyStatusSnapshot(gatewayId, {
    ...fixedCtx,
    rawVersion: v112Snapshot.rawVersion,
    versionSource: v112Snapshot.versionSource ?? 'status',
    verified: v112Snapshot.statusVerified,
    fsRename: v112Meta.fsRename,
    configUnset: v112Meta.configUnset,
  });
  assert.equal(capabilityStore.getProfileCapabilities(gatewayId, 'default').fsRename, 'supported', 'Part B pre-downgrade fsRename must be supported');
  const fenceV112 = capabilityStore.captureWriteFence(gatewayId, 'default');
  assert.equal(
    capabilityStore.recordProbeResult(fenceV112, {
      capability: 'groupWorkspace',
      ok: false,
      error: { rpcCode: -32601, source: 'gateway', message: 'unknown method' },
    }),
    true,
  );
  const preDownProfile = capabilityStore.getProfile(gatewayId);
  assert.equal(preDownProfile.negativeCache.groupWorkspace, 'unknown method', 'Part B negativeCache must store exact error reason');
  assert.equal(preDownProfile.features.groupWorkspace, 'unsupported', 'Part B features.groupWorkspace must be unsupported');

  const invBeforeDowngrade = capabilityStore.getInvalidationVersion(gatewayId);
  capabilityStore.applyStatusSnapshot(gatewayId, {
    ...fixedCtx,
    rawVersion: v0225Snapshot.rawVersion,
    versionSource: v0225Snapshot.versionSource ?? 'status',
    verified: v0225Snapshot.statusVerified,
    fsRename: v0225Meta.fsRename,
    configUnset: v0225Meta.configUnset,
  });
  const afterDowngrade = capabilityStore.getProfile(gatewayId);
  const profileCaps = capabilityStore.getProfileCapabilities(gatewayId, 'default');
  assert.ok(afterDowngrade.invalidationVersion > invBeforeDowngrade, 'Part B version-only downgrade must increment invalidationVersion');
  assert.deepEqual(afterDowngrade.negativeCache, {}, 'Part B version-only downgrade must clear negativeCache');
  assert.equal(afterDowngrade.features.groupWorkspace, 'unknown', 'Part B downgrade must reset features.groupWorkspace');
  assert.equal(capabilityStore.isFenceValid(fenceV112), false, 'Part B stale v1.1.2 fence must be invalid');
  assert.equal(capabilityStore.recordProbeResult(fenceV112, { capability: 'foldedHello', ok: true }), false, 'Part B late write with stale fence must be rejected');
  assert.equal(profileCaps.fsRename, 'legacy', 'Part B pure version-only downgrade to v0.22.5 must resolve fsRename === legacy');

  return { partATransportSwitchOk: true, partBVersionOnlyDowngradeOk: true, crossVersionVerified: true, partBFsRename: profileCaps.fsRename };
}
