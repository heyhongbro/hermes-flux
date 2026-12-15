/**
 * Single-Slot Lifecycle Parity Unit Tests for GatewayConnectionPool & connectionPhase
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GatewayConnectionPool,
  buildSlotDefaultWsUrl,
  resolveAggregateConnectionMeta,
  RPC_SOCKET_READY_STATE,
} from '../../dist/index.js';

function flushMicrotasks() {
  return new Promise((resolve) => queueMicrotask(resolve));
}

function createSocketHarness() {
  const sockets = [];
  const socketFactory = (url) => {
    const sent = [];
    const sock = {
      url,
      readyState: RPC_SOCKET_READY_STATE.CONNECTING,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      sent,
      closed: false,
      send(data) {
        sent.push(JSON.parse(data));
      },
      close() {
        if (sock.closed) return;
        sock.closed = true;
        sock.readyState = RPC_SOCKET_READY_STATE.CLOSED;
        sock.onclose?.();
      },
      triggerOpen() {
        sock.readyState = RPC_SOCKET_READY_STATE.OPEN;
        sock.onopen?.();
      },
      deliver(payload) {
        sock.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
      },
    };
    sockets.push(sock);
    return sock;
  };
  return { sockets, socketFactory };
}

test('buildSlotDefaultWsUrl normalizes bare loopback and remote hosts', () => {
  assert.equal(buildSlotDefaultWsUrl('127.0.0.1:8642', 't1'), 'ws://127.0.0.1:8642/api/ws?ticket=t1');
  assert.equal(buildSlotDefaultWsUrl('localhost:9119'), 'ws://localhost:9119/api/ws');
  assert.equal(buildSlotDefaultWsUrl('gw.example.com:8443', 'tk'), 'wss://gw.example.com:8443/api/ws?ticket=tk');
  assert.equal(buildSlotDefaultWsUrl('http://127.0.0.1:8642/'), 'ws://127.0.0.1:8642/api/ws');
});

test('resolveAggregateConnectionMeta preserves connecting and unconfigured when focusedGatewayId is unset', () => {
  const connectingMeta = resolveAggregateConnectionMeta({
    slots: [
      {
        gatewayId: 'gw-1',
        enabled: true,
        connected: false,
        phase: 'connecting',
        status: 'reconnecting',
        reconnectAttempt: 0,
      },
    ],
  });
  assert.equal(connectingMeta.phase, 'connecting');
  assert.equal(connectingMeta.gatewayConnecting, true);

  const unconfiguredMeta = resolveAggregateConnectionMeta({
    slots: [
      {
        gatewayId: 'gw-1',
        enabled: true,
        connected: false,
        phase: 'unconfigured',
        status: 'offline',
        reconnectAttempt: 0,
      },
    ],
  });
  assert.equal(unconfiguredMeta.phase, 'unconfigured');
  assert.equal(unconfiguredMeta.gatewayConnecting, false);
});

test('cold-start transient failure retries with backoff and clears timer on disconnect or disable', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.after(() => t.mock.timers.reset());
  const harness = createSocketHarness();
  let authCalls = 0;
  const pool = new GatewayConnectionPool({
    socketFactory: harness.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    authenticateGateway: async () => {
      authCalls += 1;
      if (authCalls === 1) {
        return { ok: false, authError: false, message: 'connect ECONNREFUSED 127.0.0.1:8642' };
      }
      return { ok: true, ticket: 'tk-retry', latency: 5 };
    },
  });

  pool.addGateway({ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:8642', routeKind: 'direct' });
  const ok1 = await pool.connectGateway('gw-1');
  assert.equal(ok1, false);
  const slot = pool.getSlot('gw-1');
  assert.equal(slot?.phase, 'reconnecting');
  assert.equal(slot?.reconnectAttempt, 1);
  assert.equal(slot?.authError, false);

  t.mock.timers.tick(1050);
  await flushMicrotasks();
  await flushMicrotasks();
  assert.equal(authCalls, 2);
  const sock = harness.sockets.at(-1);
  assert.ok(sock);
  sock.triggerOpen();
  sock.deliver({ jsonrpc: '2.0', id: sock.sent[0].id, result: { pong: true } });
  await flushMicrotasks();
  assert.equal(slot?.connected, true);
  assert.equal(slot?.phase, 'connected');
  assert.equal(slot?.reconnectAttempt, 0);

  pool.disconnectAll(true);
});

test('auth error stops retrying and manual-retry clears authError and manualDisconnected', async () => {
  const harness = createSocketHarness();
  let failAuth = true;
  const pool = new GatewayConnectionPool({
    socketFactory: harness.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    authenticateGateway: async () => {
      if (failAuth) {
        return { ok: false, message: '401 Unauthorized' };
      }
      return { ok: true, ticket: 'tk-ok', latency: 8 };
    },
  });

  pool.addGateway({ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:8642', routeKind: 'direct' });
  const ok1 = await pool.connectGateway('gw-1');
  assert.equal(ok1, false);
  const slot = pool.getSlot('gw-1');
  assert.equal(slot?.authError, true);
  assert.equal(slot?.phase, 'offline');

  assert.equal(await pool.wakeSlot('gw-1', 'focus'), 'disconnected');

  failAuth = false;
  const retryRes = await pool.wakeSlot('gw-1', 'manual-retry');
  assert.equal(retryRes, 'reconnecting');
  const sock = harness.sockets.at(-1);
  sock.triggerOpen();
  sock.deliver({ jsonrpc: '2.0', id: sock.sent[0].id, result: { pong: true } });
  await flushMicrotasks();
  assert.equal(slot?.connected, true);
  assert.equal(slot?.authError, false);

  pool.disconnectGateway('gw-1', true);
  assert.equal(slot?.manualDisconnected, true);
  assert.equal(await pool.wakeSlot('gw-1', 'focus'), 'disconnected');

  const manualAfterDisconnect = await pool.wakeSlot('gw-1', 'manual-retry');
  assert.equal(manualAfterDisconnect, 'reconnecting');
  const sock2 = harness.sockets.at(-1);
  sock2.triggerOpen();
  sock2.deliver({ jsonrpc: '2.0', id: sock2.sent[0].id, result: { pong: true } });
  await flushMicrotasks();
  assert.equal(slot?.connected, true);
  assert.equal(slot?.manualDisconnected, false);

  pool.disconnectAll(true);
});

test('wakeSlot does not stomp in-flight authenticateGateway within 8s and disabling clears retry', async () => {
  const harness = createSocketHarness();
  let resolveAuth;
  let authCalls = 0;
  const pool = new GatewayConnectionPool({
    socketFactory: harness.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    authenticateGateway: () => {
      authCalls += 1;
      return new Promise((resolve) => {
        resolveAuth = resolve;
      });
    },
  });

  pool.addGateway({ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:8642', routeKind: 'direct' });
  const pConnect = pool.connectGateway('gw-1');
  await flushMicrotasks();
  assert.equal(authCalls, 1);

  const wakeRes = await pool.wakeSlot('gw-1', 'focus');
  assert.equal(wakeRes, 'reconnecting');
  assert.equal(authCalls, 1);

  pool.updateGatewayConfig('gw-1', { enabled: false });
  resolveAuth({ ok: true, ticket: 'late-tk', latency: 4 });
  const connectResult = await pConnect;
  assert.equal(connectResult, false);
  assert.equal(pool.getSlot('gw-1')?.connected, false);
  assert.equal(harness.sockets.length, 0);

  pool.disconnectAll(true);
});

test('markNetworkOffline demotes live slot safely and wakeSlot restores connected on alive', async () => {
  const harness = createSocketHarness();
  const pool = new GatewayConnectionPool({
    socketFactory: harness.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    authenticateGateway: async () => ({ ok: true, ticket: 'tk-live', latency: 6 }),
  });

  pool.addGateway({ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:8642', routeKind: 'direct' });
  const pConnect = pool.connectGateway('gw-1');
  await flushMicrotasks();
  const sock = harness.sockets[0];
  sock.triggerOpen();
  sock.deliver({ jsonrpc: '2.0', id: sock.sent[0].id, result: { pong: true } });
  await pConnect;
  await flushMicrotasks();

  const slot = pool.getSlot('gw-1');
  assert.equal(slot?.connected, true);
  assert.equal(slot?.phase, 'connected');

  pool.markNetworkOffline();
  assert.equal(slot?.connected, false);
  assert.equal(slot?.phase, 'reconnecting');

  const wakePromise = pool.wakeSlot('gw-1', 'online');
  await flushMicrotasks();
  const pingMsg = sock.sent.at(-1);
  assert.equal(pingMsg?.method, 'ping');
  sock.deliver({ jsonrpc: '2.0', id: pingMsg.id, result: { pong: true } });
  const wakeRes = await wakePromise;
  assert.equal(wakeRes, 'alive');
  assert.equal(slot?.connected, true);
  assert.equal(slot?.phase, 'connected');

  pool.disconnectAll(true);
});

test('placeholder client in addGateway disables lifecycle wake and stays disconnected on disabled slot', () => {
  const listeners = new Map();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  globalThis.window = {
    addEventListener: (ev, fn) => listeners.set(`w:${ev}`, fn),
    removeEventListener: () => {},
  };
  globalThis.document = {
    visibilityState: 'visible',
    addEventListener: (ev, fn) => listeners.set(`d:${ev}`, fn),
    removeEventListener: () => {},
  };
  try {
    const harness = createSocketHarness();
    const pool = new GatewayConnectionPool({
      socketFactory: harness.socketFactory,
      enableHeartbeat: false,
      enableLifecycleWake: true,
    });
    pool.addGateway({
      id: 'gw-disabled',
      name: 'Disabled',
      url: 'http://127.0.0.1:8642',
      enabled: false,
    });
    assert.equal(listeners.size, 0);
    assert.equal(harness.sockets.length, 0);
    pool.disconnectAll(true);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
  }
});
