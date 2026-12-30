/**
 * Real RelayTunnelClient execution (direct-and-relay fail-closed) and 1B capability store
 * Part A (transport-switch) & Part B (pure version-only downgrade) verification helpers.
 * (scripts/e2e/compat-matrix/relay-session.mjs)
 */

import assert from 'node:assert/strict';
import { MatrixConfigError } from './config.mjs';

function decodeKeyBytes(raw, expectedLen, fieldName) {
  if (raw instanceof Uint8Array) {
    if (expectedLen && raw.length !== expectedLen) {
      throw new MatrixConfigError(`Invalid byte length for ${fieldName}`, 'INVALID_RELAY_SESSION');
    }
    return raw;
  }
  const str = typeof raw === 'string' ? raw.trim() : '';
  if (!str) {
    throw new MatrixConfigError(`Missing required Relay session field ${fieldName}`, 'MISSING_RELAY_SESSION');
  }
  const buf = /^[0-9a-f]+$/i.test(str) && str.length % 2 === 0
    ? Buffer.from(str, 'hex')
    : Buffer.from(str, 'base64');
  if (expectedLen && buf.length !== expectedLen) {
    throw new MatrixConfigError(`Invalid decoded length for ${fieldName}`, 'INVALID_RELAY_SESSION');
  }
  return new Uint8Array(buf);
}

/** Validate and resolve per-version RelayClientSessionConfig inputs (exits 2 if malformed/missing). */
export function resolveRelaySessionForVersion(version, relayConfig) {
  const sessions = relayConfig?.sessions;
  const entry = sessions && typeof sessions === 'object' ? (sessions[version] ?? sessions.default ?? null) : null;
  if (!entry || typeof entry !== 'object') {
    throw new MatrixConfigError(
      `Missing Relay session provisioning entry for ${version}`,
      'MISSING_RELAY_SESSION',
    );
  }
  const instanceId = typeof entry.instanceId === 'string' ? entry.instanceId.trim() : '';
  if (!instanceId) {
    throw new MatrixConfigError(`Missing instanceId in Relay session for ${version}`, 'MISSING_RELAY_SESSION');
  }
  const popWsUrlRaw = typeof entry.popWsUrl === 'string' && entry.popWsUrl.trim()
    ? entry.popWsUrl.trim()
    : relayConfig.relayPopUrl;
  let popParsed;
  try {
    popParsed = new URL(popWsUrlRaw || '');
  } catch {
    throw new MatrixConfigError(`Invalid popWsUrl in Relay session for ${version}`, 'INVALID_RELAY_POP_URL');
  }
  if (popParsed.protocol !== 'ws:' && popParsed.protocol !== 'wss:') {
    throw new MatrixConfigError(
      `Unsupported popWsUrl protocol in Relay session for ${version} (expected ws: or wss:)`,
      'INVALID_RELAY_POP_URL',
    );
  }

  const clientPrivKey = decodeKeyBytes(entry.clientPrivKeyHex ?? entry.clientPrivKey, 32, 'clientPrivKey');
  const clientPubKey = decodeKeyBytes(entry.clientPubKeyHex ?? entry.clientPubKey, 32, 'clientPubKey');
  const gwPubKey = decodeKeyBytes(entry.gwPubKeyHex ?? entry.gwPubKey, 32, 'gwPubKey');
  const ticketMintUrl = typeof entry.ticketMintUrl === 'string' ? entry.ticketMintUrl.trim() : '';
  const staticTicketRaw = entry.popTicketBase64 ?? entry.popTicketHex ?? entry.popTicket ?? '';
  if (!ticketMintUrl && !staticTicketRaw) {
    throw new MatrixConfigError(
      `Relay session for ${version} requires popTicketBase64/popTicketHex or ticketMintUrl`,
      'MISSING_RELAY_SESSION',
    );
  }

  const mintPopTicket = async () => {
    if (ticketMintUrl) {
      const res = await fetch(ticketMintUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ instanceId, version }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`POP ticket mint failed with HTTP ${res.status}`);
      const json = await res.json();
      return decodeKeyBytes(json.popTicketBase64 ?? json.popTicketHex ?? json.ticket, 0, 'mintedPopTicket');
    }
    return decodeKeyBytes(staticTicketRaw, 0, 'popTicket');
  };

  return {
    instanceId,
    popWsUrl: popParsed.toString(),
    clientPrivKey,
    clientPubKey,
    gwPubKey,
    mintPopTicket,
  };
}

/**
 * Execute real RelayTunnelClient traffic (HTTP status, password-login, ws-ticket, verified status, WS ready).
 * Never falls back to direct: any tunnel failure throws so runner exits 1.
 */
export async function runRelayPathProbe({
  version,
  relaySession,
  username,
  password,
  modules,
  deadlineMs = 15_000,
  transportFactory,
}) {
  const popTicket = await relaySession.mintPopTicket();
  const client = new modules.core.RelayTunnelClient({
    instanceId: relaySession.instanceId,
    popWsUrl: relaySession.popWsUrl,
    popTicket,
    clientPrivKey: relaySession.clientPrivKey,
    clientPubKey: relaySession.clientPubKey,
    gwPubKey: relaySession.gwPubKey,
    ...(transportFactory ? { transportFactory } : {}),
  });

  const relayOrigin = `https://${relaySession.instanceId}.relay.hermes.internal`;
  try {
    const statusRes = await client.fetch(`${relayOrigin}/api/status`, {
      method: 'GET',
      signal: AbortSignal.timeout(deadlineMs),
    });
    assert.equal(statusRes.status, 200, `Relay /api/status failed on ${version}: HTTP ${statusRes.status}`);

    const loginRes = await client.fetch(`${relayOrigin}/auth/password-login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password, provider: 'basic' }),
      signal: AbortSignal.timeout(deadlineMs),
    });
    assert.equal(loginRes.status, 200, `Relay password-login failed on ${version}: HTTP ${loginRes.status}`);
    const leakedCookies = typeof loginRes.headers.getSetCookie === 'function' ? loginRes.headers.getSetCookie() : [];
    assert.equal(leakedCookies.length, 0, 'Relay tunnel must not forward raw Set-Cookie to client');

    const authStatusRes = await client.fetch(`${relayOrigin}/api/status`, {
      method: 'GET',
      signal: AbortSignal.timeout(deadlineMs),
    });
    assert.equal(authStatusRes.status, 200);
    const authStatus = await authStatusRes.json();
    assert.ok(Boolean(authStatus.install_id), `Relay verified /api/status missing install_id on ${version}`);

    const ticketRes = await client.fetch(`${relayOrigin}/api/auth/ws-ticket`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(deadlineMs),
    });
    assert.equal(ticketRes.status, 200, `Relay ws-ticket failed on ${version}: HTTP ${ticketRes.status}`);
    const ticketJson = await ticketRes.json();
    assert.ok(typeof ticketJson.ticket === 'string' && ticketJson.ticket.length > 0);

    const sock = client.openRpcSocket('/api/ws', `ticket=${encodeURIComponent(ticketJson.ticket)}`);
    const readyReceived = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Relay WS gateway.ready timed out (${deadlineMs}ms)`)), deadlineMs);
      timer.unref?.();
      sock.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          const isReady =
            msg.method === 'gateway.ready' ||
            (msg.method === 'event' && msg.params && typeof msg.params === 'object' && msg.params.type === 'gateway.ready');
          if (isReady) {
            clearTimeout(timer);
            resolve(true);
          }
        // gate-degrade: ignore non-JSON frames while awaiting gateway.ready
        } catch {}
      };
      sock.onerror = () => {
        clearTimeout(timer);
        reject(new Error(`Relay WS socket error on ${version}`));
      };
      sock.onclose = () => {
        clearTimeout(timer);
        reject(new Error(`Relay WS closed before gateway.ready on ${version}`));
      };
    });
    sock.close();
    return {
      ok: true,
      version,
      instanceId: relaySession.instanceId,
      installIdPresent: Boolean(authStatus.install_id),
      leakedRawSetCookies: 0,
      wsReadyReceived: readyReceived,
    };
  } finally {
    client.dispose();
  }
}

/**
 * Verify 1B GatewayCapabilityStore invariants cleanly separated into:
 * - Part A: real direct -> relay transport-switch on v1.1.2 (does NOT assert fsRename === 'legacy')
 * - Part B: pure version-only downgrade v1.1.2 -> v0.22.5 with fixed transport/client/socket/identity (asserts fsRename === 'legacy')
 */
export function runCapabilityStoreChecks({
  capabilityStore,
  gatewayId = 'gw-compat-1d',
  v112Status,
  v0225Status,
}) {
  // Part A: transport-switch (direct -> relay) on v1.1.2
  capabilityStore.invalidateGateway(gatewayId, 'manual', {
    clientInstanceId: 'client-part-a',
    socketGeneration: 1,
    transportKind: 'direct-remote',
    rawVersion: v112Status.rawVersion ?? '1.1.2',
    installId: v112Status.installId ?? 'inst-112',
  });
  capabilityStore.applyStatusSnapshot(gatewayId, {
    rawVersion: v112Status.rawVersion ?? '1.1.2',
    versionSource: 'status',
    installId: v112Status.installId ?? 'inst-112',
    verified: true,
    fsRename: true,
    transportKind: 'direct-remote',
    clientInstanceId: 'client-part-a',
    socketGeneration: 1,
  });
  const fenceDirect = capabilityStore.captureWriteFence(gatewayId, 'default');
  assert.equal(
    capabilityStore.recordProbeResult(fenceDirect, {
      capability: 'groupWorkspace',
      ok: false,
      error: { rpcCode: -32601, source: 'gateway', message: 'unknown method' },
    }),
    true,
  );
  const invBeforeSwitch = capabilityStore.getInvalidationVersion(gatewayId);
  capabilityStore.invalidateGateway(gatewayId, 'transport-switch', {
    clientInstanceId: 'client-part-a',
    socketGeneration: 2,
    transportKind: 'relay',
    installId: v112Status.installId ?? 'inst-112',
  });
  const afterSwitch = capabilityStore.getProfile(gatewayId);
  assert.ok(afterSwitch.invalidationVersion > invBeforeSwitch, 'transport-switch must increment invalidationVersion');
  assert.deepEqual(afterSwitch.negativeCache, {}, 'transport-switch must clear negativeCache');
  assert.equal(capabilityStore.isFenceValid(fenceDirect), false, 'stale direct fence must be invalid');
  assert.equal(
    capabilityStore.recordProbeResult(fenceDirect, { capability: 'foldedHello', ok: true }),
    false,
    'late probe with stale direct fence must be rejected',
  );
  assert.equal(afterSwitch.transport.relayAllowsNativeAuth, false);
  assert.equal(afterSwitch.transport.relayAllowsPluginWs, false);

  // Part B: pure version-only downgrade v1.1.2 -> v0.22.5 (fixed transport, client, socket, installId)
  const fixedCtx = {
    clientInstanceId: 'client-part-b-fixed',
    socketGeneration: 7,
    transportKind: 'relay',
    installId: 'inst-fixed-identity',
  };
  capabilityStore.invalidateGateway(gatewayId, 'manual', {
    ...fixedCtx,
    rawVersion: v112Status.rawVersion ?? '1.1.2',
  });
  capabilityStore.applyStatusSnapshot(gatewayId, {
    ...fixedCtx,
    rawVersion: v112Status.rawVersion ?? '1.1.2',
    versionSource: 'status',
    verified: true,
    fsRename: true,
  });
  const fenceV112 = capabilityStore.captureWriteFence(gatewayId, 'default');
  assert.equal(
    capabilityStore.recordProbeResult(fenceV112, {
      capability: 'groupWorkspace',
      ok: false,
      error: { rpcCode: -32601, source: 'gateway', message: 'unknown method' },
    }),
    true,
  );
  const invBeforeDowngrade = capabilityStore.getInvalidationVersion(gatewayId);
  capabilityStore.applyStatusSnapshot(gatewayId, {
    ...fixedCtx,
    rawVersion: v0225Status.rawVersion ?? '0.22.5',
    versionSource: 'status',
    verified: true,
    fsRename: undefined,
  });
  const afterDowngrade = capabilityStore.getProfile(gatewayId);
  const profileCaps = capabilityStore.getProfileCapabilities(gatewayId, 'default');
  assert.ok(afterDowngrade.invalidationVersion > invBeforeDowngrade, 'version-only downgrade must increment invalidationVersion');
  assert.deepEqual(afterDowngrade.negativeCache, {}, 'version-only downgrade must clear negativeCache');
  assert.equal(capabilityStore.isFenceValid(fenceV112), false, 'stale v1.1.2 fence must be invalid');
  assert.equal(
    capabilityStore.recordProbeResult(fenceV112, { capability: 'foldedHello', ok: true }),
    false,
    'late probe with stale v1.1.2 fence must be rejected',
  );
  assert.equal(profileCaps.fsRename, 'legacy', 'Part B pure version-only downgrade to v0.22.5 must resolve fsRename === legacy');

  return {
    partATransportSwitchOk: true,
    partBVersionOnlyDowngradeOk: true,
    partBFsRename: profileCaps.fsRename,
  };
}
