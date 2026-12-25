import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GatewayConnectionPool,
  RelayAccountError,
  buildRelaySyntheticOrigin,
  createRelayAccountClient,
  parseRelayClientQuotaError,
  parseRelayRateLimitError,
} from '../../dist/index.js';

function createFakeSocket() {
  const listeners = new Set();
  const sock = {
    readyState: 0,
    sent: [],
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
    send(data) {
      this.sent.push(data);
      try {
        const msg = JSON.parse(data);
        if (msg && msg.id !== undefined && msg.method) {
          queueMicrotask(() => {
            this.onmessage?.({
              data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }),
            });
          });
        }
      // gate-degrade: fake socket ignores non-JSON test frames
      } catch {
        // non-JSON frame
      }
    },
    close(code = 1000, reason = '') {
      this.readyState = 3;
      const ev = { code, reason };
      this.onclose?.(ev);
      for (const fn of listeners) fn(ev);
    },
    emitOpen() {
      this.readyState = 1;
      this.onopen?.({});
    },
    emitClose(code, reason) {
      this.readyState = 3;
      const ev = { code, reason };
      this.onclose?.(ev);
      for (const fn of listeners) fn(ev);
    },
  };
  return sock;
}

test('parseRelayClientQuotaError parses valid 403 QUOTA_MAX_CLIENTS and cross-realm errors safely', () => {
  const err = new RelayAccountError('quota', 403, 'QUOTA_MAX_CLIENTS', {
    limit: 3,
    current: 3,
    activeSessions: [
      { deviceId: 'dev_new', label: 'iPhone', platform: 'ios', lastSeenMs: 2000, popId: 'pop-us-1' },
      { deviceId: 'dev_no_label', platform: null, lastSeenMs: null },
      { deviceId: '   ', label: 'ignored-invalid' },
      null,
      { deviceId: 'dev_old', label: 'MacBook', platform: 'macos', lastSeenMs: 1000 },
    ],
  });

  const parsed = parseRelayClientQuotaError(err);
  assert.deepEqual(parsed, {
    limit: 3,
    current: 3,
    activeSessions: [
      { deviceId: 'dev_no_label', label: 'dev_no_label', platform: null, lastSeenMs: null },
      { deviceId: 'dev_old', label: 'MacBook', platform: 'macos', lastSeenMs: 1000 },
      { deviceId: 'dev_new', label: 'iPhone', platform: 'ios', lastSeenMs: 2000 },
    ],
  });

  // Cross-realm plain Error with matching shape
  const crossRealm = Object.assign(new Error('quota'), {
    name: 'RelayAccountError',
    status: 403,
    code: 'QUOTA_MAX_CLIENTS',
    details: { limit: 'bad', current: Number.NaN, activeSessions: 'not-an-array' },
  });
  assert.deepEqual(parseRelayClientQuotaError(crossRealm), {
    limit: 3,
    current: 0,
    activeSessions: [],
  });

  // Non-matching errors return null
  assert.equal(parseRelayClientQuotaError(null), null);
  assert.equal(parseRelayClientQuotaError(new Error('other')), null);
  assert.equal(parseRelayClientQuotaError(new RelayAccountError('gw', 403, 'QUOTA_MAX_GATEWAYS', {})), null);
  assert.equal(parseRelayClientQuotaError(new RelayAccountError('unauth', 401, 'QUOTA_MAX_CLIENTS', {})), null);
});

test('parseRelayRateLimitError handles 429 with and without retryAfterSec', () => {
  assert.deepEqual(
    parseRelayRateLimitError(new RelayAccountError('rl', 429, 'RATE_LIMITED', { retryAfterSec: 11.2 })),
    { retryAfterSec: 12 },
  );
  assert.deepEqual(
    parseRelayRateLimitError(new RelayAccountError('rl', 429, 'RATE_LIMITED', {})),
    { retryAfterSec: null },
  );
  assert.deepEqual(
    parseRelayRateLimitError(new RelayAccountError('rl', 429, 'RATE_LIMITED', { retryAfterSec: 0 })),
    { retryAfterSec: null },
  );
  assert.deepEqual(
    parseRelayRateLimitError(new RelayAccountError('rl', 429, 'RATE_LIMITED', { retryAfterSec: Number.NaN })),
    { retryAfterSec: null },
  );
  assert.equal(parseRelayRateLimitError(new RelayAccountError('err', 502, 'BAD_GATEWAY', {})), null);
  assert.equal(parseRelayRateLimitError('not-an-error'), null);
});

test('disconnectUserSession uses POST connect-only with no retry on 429/502/404 and preserves 0 count', async () => {
  const calls = [];
  const client = createRelayAccountClient({
    fetchImpl: async (url, init) => {
    calls.push({ url: String(url), method: init?.method, auth: init?.headers?.authorization });
    const n = calls.length;
    if (n === 1) {
      return new Response(JSON.stringify({ ok: true, deviceId: 'dev/a b', disconnectedCount: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (n === 2) {
      return new Response(JSON.stringify({ ok: true, deviceId: 'dev_2', disconnectedCount: 2 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (n === 3) {
      return new Response(JSON.stringify({ error: 'RATE_LIMITED', code: 'RATE_LIMITED' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (n === 4) {
      return new Response(JSON.stringify({ error: 'BAD_GATEWAY' }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ error: 'DEVICE_NOT_FOUND' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
    },
  });

  const res0 = await client.disconnectUserSession({
    controlPlaneUrl: 'https://broker.example.com',
    sessionToken: 'tok_1',
    deviceId: 'dev/a b',
  });
  assert.deepEqual(res0, { ok: true, deviceId: 'dev/a b', disconnectedCount: 0 });
  assert.equal(calls[0].url, 'https://broker.example.com/v1/me/sessions/dev%2Fa%20b/disconnect');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].auth, 'Bearer tok_1');

  const res2 = await client.disconnectUserSession({
    controlPlaneUrl: 'https://broker.example.com',
    sessionToken: 'tok_1',
    deviceId: 'dev_2',
  });
  assert.deepEqual(res2, { ok: true, deviceId: 'dev_2', disconnectedCount: 2 });

  // Assert no automatic retry on 429, 502, or 404 (connect-only)
  const before429 = calls.length;
  await assert.rejects(
    () =>
      client.disconnectUserSession({
        controlPlaneUrl: 'https://broker.example.com',
        sessionToken: 'tok_1',
        deviceId: 'dev_rl',
      }),
    (err) => err instanceof RelayAccountError && err.status === 429,
  );
  assert.equal(calls.length, before429 + 1);

  const before502 = calls.length;
  await assert.rejects(
    () =>
      client.disconnectUserSession({
        controlPlaneUrl: 'https://broker.example.com',
        sessionToken: 'tok_1',
        deviceId: 'dev_502',
      }),
    (err) => err instanceof RelayAccountError && err.status === 502,
  );
  assert.equal(calls.length, before502 + 1);

  const before404 = calls.length;
  await assert.rejects(
    () =>
      client.disconnectUserSession({
        controlPlaneUrl: 'https://broker.example.com',
        sessionToken: 'tok_1',
        deviceId: 'dev_404',
      }),
    (err) => err instanceof RelayAccountError && err.status === 404,
  );
  assert.equal(calls.length, before404 + 1);
});

test('GatewayConnectionPool preserves quotaLimit across connect/resolveUrl, prevents 4009 ping-pong wake, and isolates 2 gateways', async () => {
  const quotaPayload = {
    limit: 3,
    current: 3,
    activeSessions: [{ deviceId: 'dev_old', label: 'MacBook', platform: 'macos', lastSeenMs: 1000 }],
  };
  const socketsByUrl = new Map();
  let relayAuthMode = 'quota';
  let relayAuthCount = 0;

  const pool = new GatewayConnectionPool({
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    socketFactory: (url) => {
      const sock = createFakeSocket();
      socketsByUrl.set(String(url), sock);
      return sock;
    },
    authenticateGateway: async (cfg) => {
      if (cfg.id === 'gw-direct') {
        return { ok: true, activeRouteKind: 'direct', activeEndpointUrl: cfg.url, latency: 12 };
      }
      relayAuthCount += 1;
      if (relayAuthMode === 'quota') {
        return {
          ok: false,
          authError: true,
          message: 'QUOTA_MAX_CLIENTS',
          quotaLimit: quotaPayload,
        };
      }
      if (relayAuthMode === 'non-quota-err') {
        return { ok: false, authError: true, message: 'HTTP 401 Unauthorized' };
      }
      return { ok: true, activeRouteKind: 'relay', activeEndpointUrl: cfg.url, latency: 48 };
    },
  });

  const relayOrigin = buildRelaySyntheticOrigin('inst_1');
  const relayWsUrl = relayOrigin.replace(/^https:/, 'wss:') + '/api/ws';
  pool.addGateway({ id: 'gw-direct', name: 'Office-Mac', url: 'https://office.local:9119', routeKind: 'direct' });
  pool.addGateway({ id: 'gw-relay', name: 'Home-Server', url: relayOrigin, routeKind: 'relay' });

  await pool.connectGateway('gw-direct');
  socketsByUrl.get('wss://office.local:9119/api/ws')?.emitOpen();
  await new Promise((r) => setImmediate(r));
  await pool.connectGateway('gw-relay');

  let summary = pool.getHealthSummary();
  const directSlot = summary.slots.find((s) => s.gatewayId === 'gw-direct');
  const relaySlot = summary.slots.find((s) => s.gatewayId === 'gw-relay');
  assert.equal(directSlot?.connected, true);
  assert.equal(directSlot?.quotaLimit, undefined);
  assert.equal(directSlot?.sessionDisplaced, false);
  assert.deepEqual(relaySlot?.quotaLimit, quotaPayload);
  assert.equal(relaySlot?.authError, true);

  // Route change clears quotaLimit
  pool.updateGatewayConfig('gw-relay', { routePolicy: 'relay-only' });
  assert.equal(pool.getHealthSummary().slots.find((s) => s.gatewayId === 'gw-relay')?.quotaLimit, undefined);

  // Re-connect succeeds, then 4009 SESSION_DISPLACED halts automatic wake/offline flips
  relayAuthMode = 'ok';
  await pool.connectGateway('gw-relay');
  await new Promise((r) => setImmediate(r));
  const relaySock = socketsByUrl.get(relayWsUrl);
  assert.ok(relaySock, 'expected relay socket to be opened');
  relaySock.emitOpen();
  await new Promise((r) => setImmediate(r));
  assert.equal(pool.getHealthSummary().slots.find((s) => s.gatewayId === 'gw-relay')?.connected, true);

  relaySock?.emitClose(4009, 'SESSION_DISPLACED');
  const displaced = pool.getHealthSummary().slots.find((s) => s.gatewayId === 'gw-relay');
  assert.equal(displaced?.sessionDisplaced, true);
  assert.equal(displaced?.connected, false);
  assert.equal(displaced?.authError, false);

  const authBeforeWake = relayAuthCount;
  assert.equal(await pool.wakeSlot('gw-relay', 'focus'), 'disconnected');
  assert.equal(await pool.wakeSlot('gw-relay', 'online'), 'disconnected');
  assert.equal(relayAuthCount, authBeforeWake);

  pool.markNetworkOffline();
  assert.equal(pool.getHealthSummary().slots.find((s) => s.gatewayId === 'gw-relay')?.phase, 'offline');
  assert.equal(pool.getHealthSummary().slots.find((s) => s.gatewayId === 'gw-relay')?.sessionDisplaced, true);

  // Manual retry clears sessionDisplaced and surfaces quotaLimit again
  relayAuthMode = 'quota';
  await pool.wakeSlot('gw-relay', 'manual-retry');
  const afterManual = pool.getHealthSummary().slots.find((s) => s.gatewayId === 'gw-relay');
  assert.equal(afterManual?.sessionDisplaced, false);
  assert.deepEqual(afterManual?.quotaLimit, quotaPayload);

  // Non-quota auth error clears quotaLimit
  relayAuthMode = 'non-quota-err';
  await pool.connectGateway('gw-relay');
  assert.equal(pool.getHealthSummary().slots.find((s) => s.gatewayId === 'gw-relay')?.quotaLimit, undefined);

  pool.disconnectAll();
});

test('parseRelayClientQuotaError handles invalid numeric fields, malformed entries, and null timestamps', () => {
  const err = new RelayAccountError('QUOTA_MAX_CLIENTS', 403, 'QUOTA_MAX_CLIENTS', {
    error: 'QUOTA_MAX_CLIENTS',
    limit: 0,
    current: -5,
    activeSessions: [
      null,
      [],
      { deviceId: '   ', label: 'Blank' },
      { deviceId: 'dev_b', label: '', platform: '  ', lastSeenMs: -10 },
      { deviceId: 'dev_a', label: 'Alpha', platform: 'macos', lastSeenMs: 2_000 },
      { deviceId: 'dev_c', label: 'Gamma', platform: 'ios', lastSeenMs: null },
    ],
  });
  const parsed = parseRelayClientQuotaError(err);
  assert.equal(parsed?.limit, 3);
  assert.equal(parsed?.current, 0);
  assert.deepEqual(
    parsed?.activeSessions.map((s) => s.deviceId),
    ['dev_b', 'dev_c', 'dev_a'],
  );
  assert.equal(parsed?.activeSessions[0]?.label, 'dev_b');
  assert.equal(parsed?.activeSessions[0]?.platform, null);
  assert.equal(parsed?.activeSessions[0]?.lastSeenMs, null);

  const nonArrayErr = new RelayAccountError('QUOTA_MAX_CLIENTS', 403, 'QUOTA_MAX_CLIENTS', {
    error: 'QUOTA_MAX_CLIENTS',
    activeSessions: 'not-an-array',
  });
  assert.deepEqual(parseRelayClientQuotaError(nonArrayErr)?.activeSessions, []);
});
