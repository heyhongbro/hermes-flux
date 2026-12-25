import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GatewayConnectionPool,
  RelayAccountError,
  buildRelayAccountStatusFromOverview,
  buildRelaySyntheticOrigin,
  classifyConnectionError,
  createRelayAccountClient,
  evaluateGatewayRelayAccess,
  isRelayGatewayDisabledError,
  parseRelayGatewayQuotaError,
} from '../../dist/index.js';

function createFakeSocket() {
  const listeners = new Set();
  const sock = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    addEventListener(type, fn) {
      if (type === 'close') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.delete(fn);
    },
    send() {},
    close(code = 1000, reason = '') {
      this.readyState = 3;
      const ev = { code, reason };
      this.onclose?.(ev);
      for (const fn of listeners) fn(ev);
    },
  };
  return sock;
}

test('parseRelayGatewayQuotaError parses 403 GATEWAY_RELAY_DISABLED and QUOTA_MAX_GATEWAYS safely', () => {
  const pausedErr = new RelayAccountError('paused', 403, 'GATEWAY_RELAY_DISABLED', {
    instanceId: 'inst_3',
    limit: 2,
    admittedCount: 2,
    onlineCount: 2,
    gateways: [
      { instanceId: 'inst_1', displayName: 'Office', hostname: 'office', relayEnabled: true, online: true },
      { instanceId: 'inst_2', hostname: 'home', relayEnabled: true, online: false },
      { instanceId: '   ', hostname: 'bad' },
      null,
    ],
  });
  assert.deepEqual(parseRelayGatewayQuotaError(pausedErr), {
    kind: 'paused',
    instanceId: 'inst_3',
    limit: 2,
    admittedCount: 2,
    onlineCount: 2,
    gateways: [
      { instanceId: 'inst_1', label: 'inst_1', hostname: 'office', relayEnabled: true, online: true, lastSeenMs: null, hasDirectEndpoints: false },
      { instanceId: 'inst_2', label: 'inst_2', hostname: 'home', relayEnabled: true, online: false, lastSeenMs: null, hasDirectEndpoints: false },
    ],
  });

  const quotaErr = Object.assign(new Error('quota'), {
    name: 'RelayAccountError',
    status: 403,
    code: 'QUOTA_MAX_GATEWAYS',
    details: { limit: 2, admittedCount: 2, onlineCount: 2, gateways: [] },
  });
  assert.equal(parseRelayGatewayQuotaError(quotaErr)?.kind, 'max_gateways');
  assert.equal(parseRelayGatewayQuotaError(new RelayAccountError('client', 403, 'QUOTA_MAX_CLIENTS', {})), null);
  assert.equal(parseRelayGatewayQuotaError(new RelayAccountError('unauth', 401, 'GATEWAY_RELAY_DISABLED', {})), null);

  // Branch coverage: cross-realm with malformed fields, missing label/hostname, valid lastSeenMs & hasDirectEndpoints
  const malformed = Object.assign(new Error('m'), {
    name: 'RelayAccountError',
    status: 403,
    code: 'GATEWAY_RELAY_DISABLED',
    details: {
      instanceId: '  inst_x  ',
      limit: 'bad',
      admittedCount: Number.NaN,
      onlineCount: -1,
      gateways: [
        { instanceId: 'g1', label: 'My Lab', hostname: 'lab', relayEnabled: false, online: true, lastSeenMs: 1234, hasDirectEndpoints: true },
        { instanceId: 'g2', hostname: null, relayEnabled: 'yes', online: 'no', lastSeenMs: 'bad', hasDirectEndpoints: false },
      ],
    },
  });
  const mp = parseRelayGatewayQuotaError(malformed);
  assert.equal(mp?.instanceId, 'inst_x');
  assert.equal(mp?.limit, 2);
  assert.equal(mp?.admittedCount, 0);
  assert.equal(mp?.onlineCount, 0);
  assert.equal(mp?.gateways[0].label, 'My Lab');
  assert.equal(mp?.gateways[0].lastSeenMs, 1234);
  assert.equal(mp?.gateways[0].hasDirectEndpoints, true);
  assert.equal(mp?.gateways[1].label, 'g2');
  assert.equal(mp?.gateways[1].lastSeenMs, null);
  assert.equal(mp?.gateways[1].relayEnabled, true);
  assert.equal(parseRelayGatewayQuotaError(new RelayAccountError('bad', 403, 'QUOTA_MAX_GATEWAYS', { gateways: 'nope' }))?.gateways.length, 0);
  // Missing instanceId, null item, empty instanceId, non-object item
  const edge = parseRelayGatewayQuotaError(new RelayAccountError('e', 403, 'QUOTA_MAX_GATEWAYS', {
    gateways: [null, 'str', { instanceId: '   ' }, { instanceId: 'ok_1', hostname: 'ok' }],
  }));
  assert.equal(edge?.instanceId, null);
  assert.equal(edge?.gateways.length, 1);
  assert.equal(edge?.gateways[0].instanceId, 'ok_1');
});

test('isRelayGatewayDisabledError and classifyConnectionError treat paused relay gateway as config, never auth', () => {
  assert.equal(isRelayGatewayDisabledError('GATEWAY_RELAY_DISABLED'), true);
  assert.equal(isRelayGatewayDisabledError('403 GATEWAY_RELAY_DISABLED'), true);
  assert.equal(isRelayGatewayDisabledError('invalid credentials'), false);
  assert.equal(classifyConnectionError('GATEWAY_RELAY_DISABLED', 403), 'config');
  assert.equal(classifyConnectionError('QUOTA_MAX_GATEWAYS', 403), 'config');
  assert.equal(classifyConnectionError('invalid password', 403), 'auth');
});

test('evaluateGatewayRelayAccess returns relay_paused only when signed in, bound, installed, and relayEnabled is false', () => {
  const paused = evaluateGatewayRelayAccess({
    cloudSignedIn: true,
    hasRelay: true,
    relayEnabled: false,
    status: 'connected',
    url: 'http://192.168.1.20:9119',
    pluginUpdate: { installed: true, nativeManageSupported: true, phase: 'up_to_date', checkedAtMs: 1 },
  });
  assert.equal(paused.canSelectRelay, false);
  assert.equal(paused.unavailableReason, 'relay_paused');
  assert.equal(paused.needsPluginInstallOrBind, false);

  const signedOut = evaluateGatewayRelayAccess({
    cloudSignedIn: false,
    hasRelay: true,
    relayEnabled: false,
    status: 'offline',
    pluginUpdate: { installed: true, nativeManageSupported: true, phase: 'up_to_date', checkedAtMs: 1 },
  });
  assert.equal(signedOut.unavailableReason, 'not_signed_in_only');
});

test('buildRelayAccountStatusFromOverview maps quotaPolicy.max_gateways and instance relayEnabled', () => {
  const identity = { deviceId: 'self', privKeyHex: '1'.repeat(64), pubKeyHex: '2'.repeat(64) };
  const status = buildRelayAccountStatusFromOverview({
    controlPlaneUrl: 'https://broker.hermesflux.com',
    identity,
    overview: {
      ok: true,
      user: { userId: 'u1', email: 'u@test.com', displayName: 'U', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      quotaPolicy: { max_clients: 3, max_gateways: 2 },
      instances: [
        { instanceId: 'inst_1', hostname: 'h1', gwPubKeyHex: 'a'.repeat(64), keyEpoch: 1, relayEnabled: false, activePopId: null, standbyPopId: null, activePopRegion: null, activePopHealthy: false, devices: [] },
      ],
      devices: [],
    },
  });
  assert.equal(status.maxRelayGateways, 2);
  assert.equal(status.instances[0].relayEnabled, false);
});

test('createRelayAccountClient.updateGatewayAccess sends PUT /v1/me/instances/relay-access with bearer token', async () => {
  let seen;
  const client = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      seen = { url, method: init?.method, auth: init?.headers?.authorization ?? init?.headers?.Authorization, body: JSON.parse(init?.body || '{}') };
      return new Response(
        JSON.stringify({ ok: true, limit: 2, admittedInstanceIds: ['inst_1'], pausedInstanceIds: ['inst_2'] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const res = await client.updateGatewayAccess({
    controlPlaneUrl: 'https://broker.example',
    sessionToken: 'tok_123',
    admittedInstanceIds: ['inst_1'],
  });
  assert.equal(seen.url, 'https://broker.example/v1/me/instances/relay-access');
  assert.equal(seen.method, 'PUT');
  assert.equal(seen.auth, 'Bearer tok_123');
  assert.deepEqual(seen.body, { admittedInstanceIds: ['inst_1'] });
  assert.equal(res.limit, 2);
  assert.deepEqual(res.admittedInstanceIds, ['inst_1']);
});

test('GatewayConnectionPool preserves gatewayQuotaLimit with authError=false, suppresses auto-wake, and clears on manual retry', async () => {
  const gwQuotaPayload = {
    kind: 'paused',
    instanceId: 'inst_paused',
    limit: 2,
    admittedCount: 2,
    onlineCount: 2,
    gateways: [],
  };
  let attempt = 0;
  let allowRetry = false;
  const pool = new GatewayConnectionPool({
    socketFactory: () => createFakeSocket(),
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async (cfg) => {
      attempt += 1;
      if (cfg.id === 'gw_direct' || allowRetry) return { ok: true, ticket: 'tkt_d', activeRouteKind: 'direct' };
      return {
        ok: false,
        message: 'GATEWAY_RELAY_DISABLED',
        authError: false,
        gatewayQuotaLimit: gwQuotaPayload,
      };
    },
    resolveWsUrl: (cfg) => `${cfg.url.replace(/^https:/, 'wss:')}/api/ws`,
    executeRestProxy: async () => ({ status: 200, headers: {}, body: '{}' }),
  });

  pool.addGateway({ id: 'gw_direct', name: 'Direct', url: 'https://d.example', enabled: true, routeKind: 'direct' });
  pool.addGateway({
    id: 'relay_inst_paused',
    name: 'Paused',
    url: buildRelaySyntheticOrigin('inst_paused'),
    enabled: true,
    routeKind: 'relay',
    relay: { instanceId: 'inst_paused', gwPubKey: 'a'.repeat(64) },
  });

  await pool.connectGateway('relay_inst_paused');
  const pausedSlot = pool.getHealthSummary().slots.find((s) => s.gatewayId === 'relay_inst_paused');
  assert.equal(pausedSlot?.authError, false);
  assert.deepEqual(pausedSlot?.gatewayQuotaLimit, gwQuotaPayload);
  const attemptsAfterConnect = attempt;

  // Non-manual wake must NOT retry a paused gateway
  pool.wakeSlot('relay_inst_paused', 'online');
  pool.markNetworkOffline();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(attempt, attemptsAfterConnect);

  // Manual retry clears gatewayQuotaLimit before re-authenticating
  allowRetry = true;
  await pool.wakeSlot('relay_inst_paused', 'manual-retry');
  assert.equal(attempt, attemptsAfterConnect + 1);
  assert.equal(pool.getHealthSummary().slots.find((s) => s.gatewayId === 'relay_inst_paused')?.gatewayQuotaLimit, undefined);
  pool.disconnectAll();
});
