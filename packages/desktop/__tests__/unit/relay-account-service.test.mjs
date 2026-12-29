import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  aggregateMultiGatewaySnapshots,
  createRelayAccountClient,
  detectCloneCollisions,
  RelayAccountError,
  RPC_SOCKET_READY_STATE,
} from '@hermes-flux/core';
import { createNodeBinaryWsTransport } from '../../dist/main/nodeBinaryWsTransport.mjs';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createDesktopRelaySocketFactory } from '../../dist/renderer/gateway/relayRpcSocket.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';

function createMemorySecretStore() {
  const map = new Map();
  return {
    async setSecret(k, v) {
      map.set(k, v);
      return true;
    },
    async getSecret(k) {
      return map.get(k) ?? null;
    },
    async getSecretWithStatus(k) {
      return map.has(k) ? { status: 'ok', value: map.get(k) } : { status: 'missing' };
    },
    getFailedDecryptKeys() {
      return [];
    },
    async deleteSecret(k) {
      return map.delete(k);
    },
    async hasSecret(k) {
      return map.has(k);
    },
    async listSecretKeys() {
      return Array.from(map.keys());
    },
  };
}

test('DesktopRelayAccountService persists client identity & session in SecretStore, connects tunnel, and proxies RPC sockets', async () => {
  const store = createMemorySecretStore();
  let registeredCfg = null;
  let connected = false;
  let disposedId = '';
  const fakeSock = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    sent: [],
    closed: false,
    send(d) {
      this.sent.push(d);
    },
    close() {
      this.closed = true;
    },
  };
  const fakeBridge = {
    manager: {
      getClient: (id) => (connected && id === 'inst_demo' ? { isConnected: () => true } : undefined),
      openRpcSocketForUrl: () => fakeSock,
      disposeSession: (id) => {
        disposedId = id;
        return true;
      },
    },
    fetchImpl: globalThis.fetch,
    registerSession(cfg) {
      registeredCfg = cfg;
      return {
        connect: async () => {
          connected = true;
        },
      };
    },
    isRelayUrl: () => true,
    disposeAll() {
      disposedId = '*';
    },
  };

  let authOk = true;
  const accountClient = createRelayAccountClient({
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u1',
              email: 'u@test.com',
              displayName: 'U',
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 1,
            },
            sessionToken: 'sess_tok_1',
            expiresAtMs: Date.now() + 60_000,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me')) {
        if (!authOk) return new Response(JSON.stringify({ error: 'UNAUTHORIZED' }), { status: 401 });
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u1',
              email: 'u@test.com',
              displayName: 'U',
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 1,
            },
            quotaPolicy: {},
            instances: [
              {
                instanceId: 'inst_demo',
                hostname: 'mac-home',
                gwPubKeyHex: '22'.repeat(32),
                activePopId: 'pop-cn-1',
                standbyPopId: 'pop-us-1',
                activePopRegion: 'cn-east',
                activePopHealthy: true,
                devices: [{ deviceId: 'd1', userId: 'u1', instanceId: 'inst_demo', clientPubKeyHex: 'aa'.repeat(32), label: 'win', revokedAtMs: null, revocationEpoch: 0 }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/devices')) {
        return new Response(JSON.stringify({ ok: true, device: { deviceId: 'd1' } }), { status: 200 });
      }
      if (u.endsWith('/v1/scheduler/assign')) {
        return new Response(
          JSON.stringify({
            primaryPop: { popId: 'pop-cn-1', wsUrl: 'ws://81.68.249.159:14443', regionId: 'cn-east' },
            standbyPop: null,
            popTicketB64: 'AQID',
            popManifestB64: 'BAUG',
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      throw new RelayAccountError('unexpected', 500, 'ERR');
    },
  });

  const svc = createDesktopRelayAccountService({
    relayBridge: fakeBridge,
    getSecretStore: () => store,
    accountClient,
    hostname: 'win-test',
  });

  const initial = await svc.getStatus();
  assert.equal(initial.loggedIn, false);
  assert.equal(initial.deviceId, '');

  const loginRes = await svc.login({ email: 'u@test.com', password: 'pw' });
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.status.loggedIn, true);
  assert.match(loginRes.status.deviceId, /^[0-9a-f]{24}$/);
  assert.equal(loginRes.status.instances.length, 1);

  const conn = await svc.connectInstance({ instanceId: 'inst_demo' });
  assert.equal(conn.ok, true);
  assert.equal(connected, true);
  assert.equal(conn.gatewayUrl, 'https://inst_demo.relay.hermes.internal');
  assert.equal(registeredCfg.instanceId, 'inst_demo');

  // Reuses already-connected tunnel without tearing it down
  const connReuse = await svc.connectInstance({ instanceId: 'inst_demo' });
  assert.equal(connReuse.ok, true);
  assert.equal(connReuse.popId, 'pop-cn-1');
  assert.equal(svc.disconnectInstance('inst_demo'), true);
  connected = false;

  const connMismatch = await svc.connectInstance({
    instanceId: 'inst_demo',
    gwPubKeyHex: '11'.repeat(32),
    label: 'explicit-label',
  });
  assert.equal(connMismatch.ok, false);
  assert.match(connMismatch.error, /gwPubKey mismatch/i);

  const connExplicit = await svc.connectInstance({
    instanceId: 'inst_demo',
    gwPubKeyHex: '22'.repeat(32),
    label: 'explicit-label',
  });
  assert.equal(connExplicit.ok, true);

  // Persisted gwPubKey pin survives service restart
  svc.disconnectInstance('inst_demo');
  connected = false;
  const svcRestarted = createDesktopRelayAccountService({
    relayBridge: fakeBridge,
    getSecretStore: () => store,
    accountClient,
    hostname: 'win-test',
  });
  const afterRestartSwap = await svcRestarted.connectInstance({
    instanceId: 'inst_demo',
    gwPubKeyHex: '33'.repeat(32),
  });
  assert.equal(afterRestartSwap.ok, false);
  assert.match(afterRestartSwap.error, /gwPubKey mismatch/i);

  // Corrupted secret store JSON + network error branch
  await store.setSecret('relay:account-session:v1', '{broken-json');
  const brokenStatus = await svc.getStatus();
  assert.equal(brokenStatus.loggedIn, false);
  await svc.login({ email: 'u@test.com', password: 'pw' });
  const prevThrow = accountClient.getMe;
  accountClient.getMe = async () => {
    throw new Error('network timeout');
  };
  const netErrStatus = await svc.refreshInstances();
  assert.equal(netErrStatus.ok, false);
  assert.equal(netErrStatus.status.loggedIn, true);
  accountClient.getMe = prevThrow;

  // RPC socket open -> message -> send -> error -> close (live connected tunnel)
  connected = true;
  const events = [];
  const sid = svc.openRpcSocket('wss://inst_demo.relay.hermes.internal/api/ws', (ev) => events.push(ev));
  fakeSock.onopen?.();
  fakeSock.onmessage?.({ data: 'pong' });
  fakeSock.onmessage?.({ data: 123 });
  fakeSock.onerror?.();
  assert.equal(svc.sendRpcSocket(sid, 'ping'), true);
  assert.equal(svc.sendRpcSocket(9999, 'missing'), false);
  assert.deepEqual(fakeSock.sent, ['ping']);
  svc.closeRpcSocket(sid, 1000, 'done');
  svc.closeRpcSocket(9999, 1000, 'missing');
  assert.equal(fakeSock.closed, true);
  assert.equal(events.some((e) => e.kind === 'open'), true);
  assert.equal(events.some((e) => e.kind === 'message' && e.data === 'pong'), true);
  assert.equal(events.some((e) => e.kind === 'error'), true);

  // Error branches: login failure, connect missing instance, disposeAll
  const badLogin = await svc.login({ email: 'u@test.com', password: 'bad', controlPlaneUrl: 'ftp://bad' });
  assert.equal(badLogin.ok, false);
  const missingInst = await svc.connectInstance({ instanceId: 'inst_unknown' });
  assert.equal(missingInst.ok, false);

  assert.equal(svc.disconnectInstance('inst_demo'), true);
  assert.equal(disposedId, 'inst_demo');

  // Expired 401 clears stored session
  authOk = false;
  const expired = await svc.refreshInstances();
  assert.equal(expired.status.loggedIn, false);
  const unauthConn = await svc.connectInstance({ instanceId: 'inst_demo' });
  assert.equal(unauthConn.ok, false);

  svc.disposeAll();
  await svc.logout();
  assert.equal(disposedId, '*');
});

test('createDesktopRelaySocketFactory and createSettingsRelayController handle relay RPC & UI state', async () => {
  // Missing bridge throws on relay URL; direct WS delegates to createBrowserRpcSocket
  const missingFactory = createDesktopRelaySocketFactory(() => undefined);
  assert.throws(() => missingFactory('wss://inst_demo.relay.hermes.internal/api/ws'));
  const directSock = missingFactory('ws://127.0.0.1:18789/api/ws');
  directSock.onerror = () => {};
  directSock.close();

  let listener = null;
  const sent = [];
  let closed = false;
  let openShouldReject = false;
  const factory = createDesktopRelaySocketFactory(() => ({
    relayRpcOpen: async () => {
      if (openShouldReject) throw new Error('open failed');
      return 7;
    },
    relayRpcSend: async (_id, d) => {
      sent.push(d);
      return true;
    },
    relayRpcClose: async () => {
      closed = true;
    },
    onRelayRpcEvent: (cb) => {
      listener = cb;
      return () => {
        listener = null;
      };
    },
  }));

  const sock = factory('wss://inst_demo.relay.hermes.internal/api/ws');
  assert.equal(sock.readyState, RPC_SOCKET_READY_STATE.CONNECTING);
  sock.send('queued-before-open');
  await Promise.resolve();
  await Promise.resolve();
  listener({ socketId: 99, kind: 'open' });
  listener({ socketId: 7, kind: 'open' });
  assert.equal(sock.readyState, RPC_SOCKET_READY_STATE.OPEN);
  assert.deepEqual(sent, ['queued-before-open']);
  let gotMsg = '';
  let gotErr = false;
  let gotClose = false;
  sock.onmessage = (ev) => {
    gotMsg = String(ev.data);
  };
  sock.onerror = () => {
    gotErr = true;
  };
  sock.onclose = () => {
    gotClose = true;
  };
  listener({ socketId: 7, kind: 'message', data: 'hello' });
  assert.equal(gotMsg, 'hello');
  listener({ socketId: 7, kind: 'error' });
  assert.equal(gotErr, true);
  listener({ socketId: 7, kind: 'close' });
  assert.equal(gotClose, true);
  sock.send('after-close');
  sock.close(1000, 'bye');

  // Close before open completes + open rejection
  const earlySock = factory('wss://inst_demo.relay.hermes.internal/api/ws');
  earlySock.close(1000, 'early');
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(closed, true);

  openShouldReject = true;
  let rejErr = false;
  const rejSock = factory('wss://inst_demo.relay.hermes.internal/api/ws');
  rejSock.onerror = () => {
    rejErr = true;
  };
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(rejErr, true);

  // Early IPC event arriving before relayRpcOpen resolves is buffered & replayed
  let resolveOpen;
  const earlyEventFactory = createDesktopRelaySocketFactory(() => ({
    relayRpcOpen: () => new Promise((r) => { resolveOpen = r; }),
    relayRpcSend: async () => true,
    relayRpcClose: async () => {},
    onRelayRpcEvent: (cb) => {
      listener = cb;
      return () => { listener = null; };
    },
  }));
  let earlyOpened = false;
  const bufferedSock = earlyEventFactory('wss://inst_demo.relay.hermes.internal/api/ws');
  bufferedSock.onopen = () => { earlyOpened = true; };
  listener({ socketId: 12, kind: 'open' });
  resolveOpen(12);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(earlyOpened, true);

  let savedConfigs = [];
  const state = { settingsGatewayId: '', profileName: 'default', lang: 'zh' };
  let loginOk = true;
  let connectOk = true;
  let singleConnectCalls = 0;
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayGetAccountStatus: async () => ({
        loggedIn: false,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        deviceId: 'dev_1',
        clientPubKeyHex: 'aa'.repeat(32),
        instances: [],
      }),
      relayLogin: async () =>
        loginOk
          ? {
              ok: true,
              status: {
                loggedIn: true,
                controlPlaneUrl: 'https://cloud.hermesflux.com',
                user: {
                  userId: 'u1',
                  email: 'u@test.com',
                  displayName: null,
                  policyId: 'default',
                  disabled: false,
                  hasPassword: true,
                  createdAtMs: 1,
                },
                deviceId: 'dev_1',
                clientPubKeyHex: 'aa'.repeat(32),
                instances: [
                  {
                    instanceId: 'inst_demo',
                    hostname: 'home-box',
                    gwPubKeyHex: '22'.repeat(32),
                    activePopId: 'pop-cn-1',
                    standbyPopId: null,
                    activePopRegion: 'cn-east',
                    activePopHealthy: true,
                    devices: [],
                  },
                ],
              },
            }
          : { ok: false, error: 'bad password' },
      relayRefreshInstances: async () => ({ ok: false, error: 'offline' }),
      relayConnectInstance: async () =>
        connectOk
          ? {
              ok: true,
              instanceId: 'inst_demo',
              gatewayUrl: 'https://inst_demo.relay.hermes.internal',
              popId: 'pop-cn-1',
              regionId: 'cn-east',
            }
          : { ok: false, error: 'pop offline' },
      relayLogout: async () => ({ ok: true }),
    }),
    getGatewayConfigs: () => savedConfigs,
    saveGatewayConfigs: (next) => {
      savedConfigs = [...next];
      return { ok: true };
    },
    connect: async () => { singleConnectCalls += 1; },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  await ctrl.ensureLoaded();
  await ctrl.ensureLoaded();
  assert.equal(ctrl.getSnapshot().status, 'signed_out');

  loginOk = false;
  const badL = await ctrl.actions.onRelayLogin({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    email: 'u@test.com',
    password: 'bad',
  });
  assert.equal(badL.ok, false);

  loginOk = true;
  const lr = await ctrl.actions.onRelayLogin({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    email: 'u@test.com',
    password: 'pw',
  });
  assert.equal(lr.ok, true);
  assert.equal(ctrl.getSnapshot().instances.length, 1);

  await ctrl.actions.onRelayRefreshInstances();
  assert.equal(ctrl.getSnapshot().error, 'offline');

  connectOk = false;
  const badC = await ctrl.actions.onRelayConnectInstance('inst_demo');
  assert.equal(badC.ok, false);

  connectOk = true;
  const cr = await ctrl.actions.onRelayConnectInstance('inst_demo');
  assert.equal(cr.ok, true);
  assert.equal(savedConfigs.length, 1);
  assert.equal(savedConfigs[0].routeKind, 'relay');
  assert.equal(savedConfigs[0].url, 'https://inst_demo.relay.hermes.internal');
  assert.equal(singleConnectCalls, 2);

  await ctrl.actions.onRelayLogout();
  assert.equal(ctrl.getSnapshot().status, 'signed_out');
  assert.equal(savedConfigs.length, 0);

  // Legacy direct gateway preserved alongside cloud instances on ensureLoaded/refresh + logout cleanup
  let legacyConfigs = [];
  let legacySynced = 0;
  let legacyDisconnected = 0;
  const legacyState = {
    settingsGatewayId: '',
    gatewayUrl: 'http://127.0.0.1:18789',
    username: 'admin',
    profileName: 'default',
  };
  const legacyCtrl = createSettingsRelayController({
    getState: () => legacyState,
    getDesktopApi: () => ({
      relayGetAccountStatus: async () => ({
        loggedIn: true,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        user: {
          userId: 'u1',
          email: 'u@test.com',
          displayName: null,
          policyId: 'default',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
        deviceId: 'dev_1',
        clientPubKeyHex: 'aa'.repeat(32),
        instances: [
          {
            instanceId: 'inst_cloud1',
            hostname: 'cloud-box',
            gwPubKeyHex: '22'.repeat(32),
            activePopId: 'pop-cn-1',
            standbyPopId: null,
            activePopRegion: 'cn-east',
            activePopHealthy: true,
            devices: [],
          },
        ],
      }),
      relayRefreshInstances: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: {
            userId: 'u1',
            email: 'u@test.com',
            displayName: null,
            policyId: 'default',
            disabled: false,
            hasPassword: true,
            createdAtMs: 1,
          },
          deviceId: 'dev_1',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [
            {
              instanceId: 'inst_cloud1',
              hostname: 'cloud-box',
              gwPubKeyHex: '22'.repeat(32),
              activePopId: 'pop-cn-1',
              standbyPopId: null,
              activePopRegion: 'cn-east',
              activePopHealthy: true,
              devices: [],
            },
          ],
        },
      }),
      relayLogout: async () => ({ ok: true }),
    }),
    getGatewayConfigs: () => legacyConfigs,
    saveGatewayConfigs: (next) => {
      legacyConfigs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async (opts) => {
      if (opts?.connectIds?.length) legacySynced += 1;
      if (opts?.disconnectIds?.length) legacyDisconnected += 1;
    },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await legacyCtrl.ensureLoaded();
  assert.equal(legacyConfigs.length, 2);
  assert.equal(legacyConfigs[0].routeKind, 'direct');
  assert.equal(legacyConfigs[1].routeKind, 'relay');
  assert.equal(legacySynced, 1);
  await legacyCtrl.actions.onRelayRefreshInstances();
  await legacyCtrl.actions.onRelayLogout();
  assert.equal(legacyConfigs.length, 1);
  assert.equal(legacyConfigs[0].routeKind, 'direct');
  assert.equal(legacyDisconnected, 1);

  // Multi-gateway syncConfiguredGateways branch + unavailable bridge + status error catch
  let syncedCount = 0;
  let multiConfigs = [
    { id: 'gw_local', name: 'Local', url: 'http://127.0.0.1:18789', enabled: true, routeKind: 'direct' },
  ];
  const multiCtrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayGetAccountStatus: async () => {
        throw new Error('ipc failed');
      },
      relayConnectInstance: async () => ({
        ok: true,
        instanceId: 'inst_demo',
        gatewayUrl: 'https://inst_demo.relay.hermes.internal',
      }),
    }),
    getGatewayConfigs: () => multiConfigs,
    saveGatewayConfigs: (next) => {
      multiConfigs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async () => {
      syncedCount += 1;
    },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await multiCtrl.ensureLoaded();
  assert.equal(multiCtrl.getSnapshot().error, 'ipc failed');
  const mConn = await multiCtrl.actions.onRelayConnectInstance('inst_demo');
  assert.equal(mConn.ok, true);
  assert.equal(syncedCount, 1);

  const emptyCtrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => undefined,
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await emptyCtrl.ensureLoaded();
  await emptyCtrl.actions.onRelayRefreshInstances();
  assert.equal((await emptyCtrl.actions.onRelayLogin({ controlPlaneUrl: '', email: 'a@b', password: 'p' })).ok, false);
  assert.equal((await emptyCtrl.actions.onRelayConnectInstance('inst_demo')).ok, false);

  // Empty & offline-only cloud instances coverage + multi-instance client toggle & stale pruning
  let offlineConfigs = [];
  let loginStep = 0;
  const offlineCtrl = createSettingsRelayController({
    getState: () => ({ ...state, gatewayUrl: '' }),
    getDesktopApi: () => ({
      relayGetAccountStatus: async () => ({
        loggedIn: true,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        deviceId: 'dev_1',
        clientPubKeyHex: 'aa'.repeat(32),
        instances: [],
      }),
      relayLogin: async () => {
        loginStep += 1;
        return {
          ok: true,
          status: {
            loggedIn: true,
            controlPlaneUrl: 'https://cloud.hermesflux.com',
            deviceId: 'dev_1',
            clientPubKeyHex: 'aa'.repeat(32),
            instances:
              loginStep === 1
                ? [
                    {
                      instanceId: 'inst_off',
                      hostname: '',
                      gwPubKeyHex: '22'.repeat(32),
                      activePopId: null,
                      standbyPopId: null,
                      activePopRegion: null,
                      activePopHealthy: false,
                      devices: [],
                    },
                  ]
                : [],
          },
        };
      },
    }),
    getGatewayConfigs: () => offlineConfigs,
    saveGatewayConfigs: (next) => {
      offlineConfigs = [...next];
      return { ok: true };
    },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await offlineCtrl.ensureLoaded();
  await offlineCtrl.actions.onRelayLogin({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    email: 'u@test.com',
    password: 'pw',
  });
  assert.equal(offlineConfigs.length, 1);
  await offlineCtrl.actions.onRelayLogin({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    email: 'u@test.com',
    password: 'pw',
  });
});

test('createNodeBinaryWsTransport handles RFC 6455 binary frames, fragmentation, ping/pong, close codes, and errors', async () => {
  assert.throws(() => createNodeBinaryWsTransport('http://127.0.0.1:8080/ws'));

  function encodeServerFrame(opcode, payload, fin = true) {
    const len = payload.length;
    let hdr;
    if (len < 126) {
      hdr = Buffer.from([(fin ? 0x80 : 0x00) | opcode, len]);
    } else if (len < 65536) {
      hdr = Buffer.from([(fin ? 0x80 : 0x00) | opcode, 126, (len >> 8) & 0xff, len & 0xff]);
    } else {
      hdr = Buffer.alloc(10);
      hdr[0] = (fin ? 0x80 : 0x00) | opcode;
      hdr[1] = 127;
      hdr.writeBigUInt64BE(BigInt(len), 2);
    }
    return Buffer.concat([hdr, payload]);
  }

  let sawPong = false;
  const sockets = new Set();
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end('nope');
  });
  server.on('upgrade', (req, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    if (req.url === '/not-ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.end();
      return;
    }
    if (req.url === '/bad-accept') {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: wrong\r\n\r\n',
      );
      socket.end();
      return;
    }
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    if (req.url === '/with-head') {
      const mKey = Buffer.from([1, 2, 3, 4]);
      const data = Buffer.from([9, 8]);
      const maskedFrame = Buffer.from([0x82, 0x82, ...mKey, data[0] ^ mKey[0], data[1] ^ mKey[1]]);
      const pongFrame = encodeServerFrame(0x0a, Buffer.alloc(0));
      const emptyClose = encodeServerFrame(0x08, Buffer.alloc(0));
      socket.write(
        Buffer.concat([
          Buffer.from(
            `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
          ),
          maskedFrame,
          pongFrame,
          emptyClose,
        ]),
      );
      socket.end();
      return;
    }
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 6) {
        const op = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 8) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 14) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < len; i += 1) payload[i] ^= mask[i & 3];
        buf = buf.subarray(off + 4 + len);
        if (op === 0x08) {
          socket.end();
          continue;
        }
        if (op === 0x0a) {
          sawPong = true;
          const closeBody = Buffer.concat([Buffer.from([0x0f, 0xa9]), Buffer.from('displaced')]);
          socket.write(encodeServerFrame(0x08, closeBody));
          continue;
        }
        if (op === 0x02) {
          if (payload.length >= 65536) {
            const bigFrame = encodeServerFrame(0x02, payload);
            socket.write(bigFrame.subarray(0, 12));
            socket.write(bigFrame.subarray(12));
          } else if (payload.length > 100) {
            socket.write(encodeServerFrame(0x02, payload));
          } else {
            socket.write(encodeServerFrame(0x09, Buffer.from('hb')));
            socket.write(encodeServerFrame(0x02, payload.subarray(0, 2), false));
            socket.write(encodeServerFrame(0x00, payload.subarray(2), true));
          }
        }
      }
    });
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    // Non-101 HTTP response emits error & close
    await new Promise((resolve) => {
      const wsErr = createNodeBinaryWsTransport(`ws://127.0.0.1:${port}/not-ws`);
      let gotErr = false;
      wsErr.onError(() => { gotErr = true; });
      wsErr.onClose((code) => {
        assert.equal(gotErr, true);
        assert.equal(code, 1006);
        resolve();
      });
    });

    // Invalid Sec-WebSocket-Accept emits 1002
    await new Promise((resolve) => {
      const wsBad = createNodeBinaryWsTransport(`ws://127.0.0.1:${port}/bad-accept`);
      let gotErr = false;
      wsBad.onError(() => { gotErr = true; });
      wsBad.onClose((code) => {
        assert.equal(gotErr, true);
        assert.equal(code, 1002);
        resolve();
      });
    });

    // Upgrade response carrying trailing head bytes (masked frame + pong + empty close)
    const headMsgs = [];
    const headClose = await new Promise((resolve) => {
      const wsHead = createNodeBinaryWsTransport(`ws://127.0.0.1:${port}/with-head`);
      wsHead.onBinaryMessage((d) => headMsgs.push(Array.from(d)));
      wsHead.onClose((code) => resolve(code));
    });
    assert.deepEqual(headMsgs, [[9, 8]]);
    assert.equal(headClose, 1005);

    // Full binary send/recv (pre-open queue + 16-bit + 64-bit split + ping/pong + fragmented + 4009)
    const received = [];
    const closeInfo = await new Promise((resolve, reject) => {
      const ws = createNodeBinaryWsTransport(`ws://127.0.0.1:${port}/ws`);
      const offErr = ws.onError(reject);
      const offOpen = ws.onOpen(() => {
        ws.sendBinary(new Uint8Array(66000).fill(3));
        ws.sendBinary(new Uint8Array(200).fill(7));
        ws.sendBinary(new Uint8Array([1, 2, 3, 4]));
      });
      // Queue frame before upgrade completes
      ws.sendBinary(new Uint8Array(150).fill(5));
      const offMsg = ws.onBinaryMessage((d) => received.push(d));
      const offClose = ws.onClose((code, reason) => {
        offErr();
        offOpen();
        offMsg();
        offClose();
        resolve({ code, reason });
      });
    });
    assert.equal(received.length, 4);
    assert.equal(received[0].length, 150);
    assert.equal(received[1].length, 66000);
    assert.equal(received[2].length, 200);
    assert.deepEqual(Array.from(received[3]), [1, 2, 3, 4]);
    assert.equal(sawPong, true);
    assert.equal(closeInfo.code, 4009);
    assert.equal(closeInfo.reason, 'displaced');

    // Close before upgrade completes + duplicate close
    const wsEarly = createNodeBinaryWsTransport(`ws://127.0.0.1:${port}/ws`);
    wsEarly.close(1000, 'early');
    wsEarly.close(1000, 'dup');

    // Client-initiated close after open
    const wsClose = createNodeBinaryWsTransport(`ws://127.0.0.1:${port}/ws`);
    await new Promise((resolve) => {
      wsClose.onOpen(() => {
        wsClose.close(1000, 'bye');
        resolve();
      });
    });
  } finally {
    for (const s of sockets) s.destroy();
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test('Multi-instance cloud gateways support client-side enable/disable and stale pruning', async () => {
  const disconnectedInstances = [];
  const syncCalls = [];
  let configs = [
    {
      id: 'relay_inst_a',
      name: 'Mac A',
      url: 'https://inst_a.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_a', gwPubKey: '11'.repeat(32) },
    },
    {
      id: 'relay_inst_b',
      name: 'Mac B',
      url: 'https://inst_b.relay.hermes.internal',
      enabled: false,
      routeKind: 'relay',
      relay: { instanceId: 'inst_b', gwPubKey: '22'.repeat(32) },
    },
    {
      id: 'relay_inst_stale',
      name: 'Old Mac',
      url: 'https://inst_stale.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_stale', gwPubKey: '33'.repeat(32) },
    },
  ];
  const state = {
    settingsGatewayId: 'relay_inst_a',
    gatewayUrl: '',
    username: '',
    password: '',
    profileName: 'default',
    gatewayConnected: true,
    gatewayConnecting: false,
    gatewayLatencyMs: 20,
    gatewayCount: 3,
  };
  const desktopApi = {
    relayGetAccountStatus: async () => ({
      loggedIn: true,
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      deviceId: 'dev_1',
      clientPubKeyHex: 'aa'.repeat(32),
      instances: [
        {
          instanceId: 'inst_a',
          hostname: 'Mac A',
          gwPubKeyHex: '11'.repeat(32),
          activePopId: 'pop-cn-1',
          standbyPopId: null,
          activePopRegion: 'cn-east',
          activePopHealthy: true,
          devices: [],
        },
        {
          instanceId: 'inst_b',
          hostname: 'Mac B',
          gwPubKeyHex: '22'.repeat(32),
          activePopId: 'pop-us-1',
          standbyPopId: null,
          activePopRegion: 'us-west',
          activePopHealthy: true,
          devices: [],
        },
      ],
    }),
    relayRefreshInstances: async () => ({
      ok: true,
      status: await desktopApi.relayGetAccountStatus(),
    }),
    relayDisconnectInstance: async (id) => {
      disconnectedInstances.push(id);
      return true;
    },
  };

  const relayCtrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => desktopApi,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
    },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  await relayCtrl.ensureLoaded();
  assert.equal(configs.some((c) => c.id === 'relay_inst_stale'), false);
  assert.deepEqual(disconnectedInstances, ['inst_stale']);
  const instB = configs.find((c) => c.id === 'relay_inst_b');
  assert.equal(instB?.enabled, false);
  assert.deepEqual(syncCalls.at(-1)?.connectIds, ['relay_inst_a']);
  assert.deepEqual(syncCalls.at(-1)?.disconnectIds, ['relay_inst_stale']);

  const gwCtrl = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getDesktopApi: () => desktopApi,
    testConnection: async () => ({ ok: true }),
    connect: async () => {},
    disconnect: () => {},
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
    },
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => await fn(),
  });

  await gwCtrl.actions.onToggleGatewayEnabled('relay_inst_a', false);
  assert.equal(configs.find((c) => c.id === 'relay_inst_a')?.enabled, false);
  assert.equal(disconnectedInstances.includes('inst_a'), true);
  assert.deepEqual(syncCalls.at(-1)?.disconnectIds, ['relay_inst_a']);

  await gwCtrl.actions.onToggleGatewayEnabled('relay_inst_a', true);
  assert.equal(configs.find((c) => c.id === 'relay_inst_a')?.enabled, true);
  assert.deepEqual(syncCalls.at(-1)?.connectIds, ['relay_inst_a']);
});

test('createDesktopRelayAccountService coalesces concurrent connectInstance calls for the same instance', async () => {
  const store = createMemorySecretStore();
  let assignCalls = 0;
  let registerCalls = 0;
  let disposeCalls = 0;
  let connected = false;

  let releaseAssign = () => {};
  const assignGate = new Promise((resolve) => {
    releaseAssign = resolve;
  });
  let releaseConnect = () => {};
  const connectGate = new Promise((resolve) => {
    releaseConnect = resolve;
  });

  const svc = createDesktopRelayAccountService({
    relayBridge: {
      manager: {
        getClient: () => ({ isConnected: () => connected }),
        openRpcSocketForUrl: () => ({}),
      },
      registerSession: () => {
        registerCalls += 1;
        return {
          isConnected: () => connected,
          connect: async () => {
            await connectGate;
            connected = true;
          },
        };
      },
      disposeSession: () => {
        disposeCalls += 1;
        return true;
      },
      disposeAll: () => {},
    },
    getSecretStore: () => store,
    accountClient: createRelayAccountClient({
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith('/v1/auth/login')) {
          return new Response(
            JSON.stringify({
              sessionToken: 'tok_1',
              expiresAtMs: Date.now() + 60_000,
              user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
            }),
            { status: 200 },
          );
        }
        if (u.endsWith('/v1/me')) {
          return new Response(
            JSON.stringify({
              user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
              instances: [{ instanceId: 'inst_race', hostname: 'box', gwPubKeyHex: '11'.repeat(32), online: true }],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/devices')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (u.endsWith('/v1/scheduler/assign')) {
          assignCalls += 1;
          await assignGate;
          return new Response(
            JSON.stringify({
              primaryPop: { popId: 'pop-us-1', regionId: 'us-la', wsUrl: 'wss://us1.relay' },
              popTicketB64: 'AQID',
            }),
            { status: 200 },
          );
        }
        return new Response('{}', { status: 200 });
      },
    }),
    hostname: 'win-race',
  });

  await svc.login({ email: 'u@test.com', password: 'pw' });
  const pending = Promise.all([
    svc.connectInstance({ instanceId: 'inst_race' }),
    svc.connectInstance({ instanceId: 'inst_race' }),
    svc.connectInstance({ instanceId: 'inst_race' }),
  ]);
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  releaseAssign();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  releaseConnect();
  const results = await pending;

  assert.equal(results.every((r) => r.ok), true);
  assert.equal(assignCalls, 1);
  assert.equal(registerCalls, 1);
  assert.equal(disposeCalls, 0);
});

test('DesktopRelayAccountService supports OTP auth, pre-auth keys, instance/device management, usage/devices status, and 401 session cleanup', async () => {
  const store = createMemorySecretStore();
  const disposedIds = [];
  const connected = new Set();
  const seenCalls = [];
  let force401 = false;
  let instanceName = 'Mac Mini';
  let instances = [
    {
      instanceId: 'inst_cloud_1',
      hostname: 'mac-mini',
      displayName: instanceName,
      gwPubKeyHex: '44'.repeat(32),
      activePopId: 'pop-cn-1',
      standbyPopId: null,
      activePopRegion: 'cn-east',
      activePopHealthy: true,
      devices: [],
    },
  ];
  let devices = [
    {
      deviceId: 'dev_other',
      userId: 'u1',
      instanceId: 'inst_cloud_1',
      clientPubKeyHex: 'bb'.repeat(32),
      label: 'old-phone',
      revokedAtMs: null,
      revocationEpoch: 0,
    },
  ];

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      seenCalls.push({ method: init?.method ?? 'GET', url: u, body });

      if (u.endsWith('/v1/auth/otp/request')) {
        return new Response(JSON.stringify({ ok: true, expiresInSec: 300 }), { status: 200 });
      }
      if (u.endsWith('/v1/auth/otp/verify')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u1',
              email: 'otp@test.com',
              displayName: 'OTP User',
              policyId: 'pro',
              disabled: false,
              hasPassword: false,
              createdAtMs: 1,
            },
            sessionToken: 'sess_otp_1',
            expiresAtMs: Date.now() + 60_000,
          }),
          { status: 200 },
        );
      }
      if (force401) {
        return new Response(JSON.stringify({ error: 'UNAUTHORIZED' }), { status: 401 });
      }
      if (u.endsWith('/v1/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'u1',
              email: 'otp@test.com',
              displayName: 'OTP User',
              policyId: 'pro',
              disabled: false,
              hasPassword: false,
              createdAtMs: 1,
            },
            quotaPolicy: {},
            usage: { monthlyBytes: 1024, limitBytes: 1048576 },
            instances,
            devices,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/auth/pre-auth-keys')) {
        return new Response(
          JSON.stringify({
            ok: true,
            preAuthKey: 'pak_secret_123',
            expiresAtMs: 9999999,
            ttlSec: body?.ttlSec ?? 600,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/instances/inst_cloud_1') && init?.method === 'PATCH') {
        instanceName = body.displayName;
        instances = instances.map((i) => ({ ...i, displayName: instanceName }));
        return new Response(
          JSON.stringify({ ok: true, instanceId: 'inst_cloud_1', displayName: instanceName }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/instances/inst_cloud_1') && init?.method === 'DELETE') {
        instances = [];
        return new Response(
          JSON.stringify({ ok: true, instanceId: 'inst_cloud_1', revokedDeviceIds: ['dev_other'] }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/devices/dev_other') && init?.method === 'DELETE') {
        devices = [];
        return new Response(
          JSON.stringify({ ok: true, deviceId: 'dev_other', instanceId: 'inst_cloud_1', revocationEpoch: 1 }),
          { status: 200 },
        );
      }
      if (u.endsWith('/devices')) {
        return new Response(JSON.stringify({ ok: true, device: { deviceId: 'd1' } }), { status: 200 });
      }
      if (u.endsWith('/v1/scheduler/assign')) {
        return new Response(
          JSON.stringify({
            primaryPop: { popId: 'pop-cn-1', wsUrl: 'wss://cn1.relay.hermesflux.com', regionId: 'cn-east' },
            standbyPop: null,
            popTicketB64: 'AQID',
            popManifestB64: 'BAUG',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 });
    },
  });

  const svc = createDesktopRelayAccountService({
    relayBridge: {
      manager: {
        getClient: (id) => (connected.has(id) ? { isConnected: () => true } : undefined),
        openRpcSocketForUrl: () => ({}),
        disposeSession: (id) => {
          disposedIds.push(id);
          return connected.delete(id.trim().toLowerCase());
        },
      },
      fetchImpl: globalThis.fetch,
      registerSession: (cfg) => ({
        connect: async () => {
          connected.add(cfg.instanceId.trim().toLowerCase());
        },
      }),
      isRelayUrl: () => true,
      disposeAll: () => {},
    },
    getSecretStore: () => store,
    accountClient,
    hostname: 'win-otp',
  });

  // Logged-out status defaults devices to []
  const loggedOut = await svc.getStatus();
  assert.equal(loggedOut.loggedIn, false);
  assert.deepEqual(loggedOut.devices, []);

  // Unauthenticated mutations fail cleanly
  assert.equal((await svc.createPreAuthKey()).ok, false);
  assert.equal((await svc.renameInstance({ instanceId: 'inst_cloud_1', displayName: 'X' })).ok, false);
  assert.equal((await svc.unbindInstance({ instanceId: 'inst_cloud_1' })).ok, false);
  assert.equal((await svc.revokeDevice({ deviceId: 'dev_other' })).ok, false);

  // requestOtp + invalid URL branch
  const badOtp = await svc.requestOtp({ controlPlaneUrl: 'ftp://invalid', email: 'otp@test.com' });
  assert.equal(badOtp.ok, false);
  const otpReq = await svc.requestOtp({ email: 'otp@test.com' });
  assert.deepEqual(otpReq, { ok: true, expiresInSec: 300 });

  // verifyOtp persists session and populates usage + devices
  const verifyRes = await svc.verifyOtp({ email: 'otp@test.com', code: '123456' });
  assert.equal(verifyRes.ok, true);
  assert.equal(verifyRes.status.loggedIn, true);
  assert.deepEqual(verifyRes.status.usage, { monthlyBytes: 1024, limitBytes: 1048576 });
  assert.equal(verifyRes.status.devices.length, 1);
  assert.equal(await store.hasSecret('relay:account-session:v1'), true);

  // createPreAuthKey
  const keyRes = await svc.createPreAuthKey({ ttlSec: 900 });
  assert.deepEqual(keyRes, {
    ok: true,
    preAuthKey: 'pak_secret_123',
    expiresAtMs: 9999999,
    ttlSec: 900,
  });

  // renameInstance
  const renameRes = await svc.renameInstance({ instanceId: 'inst_cloud_1', displayName: 'Studio Box' });
  assert.equal(renameRes.ok, true);
  assert.equal(renameRes.status.instances[0].displayName, 'Studio Box');

  // revokeDevice
  const revokeRes = await svc.revokeDevice({ deviceId: 'dev_other' });
  assert.equal(revokeRes.ok, true);
  assert.deepEqual(revokeRes.status.devices, []);

  // connect then unbindInstance disconnects tunnel and removes pop metadata
  const connRes = await svc.connectInstance({ instanceId: 'inst_cloud_1' });
  assert.equal(connRes.ok, true);
  assert.equal(connRes.popId, 'pop-cn-1');
  const unbindRes = await svc.unbindInstance({ instanceId: 'inst_cloud_1' });
  assert.equal(unbindRes.ok, true);
  assert.deepEqual(unbindRes.status.instances, []);
  assert.deepEqual(disposedIds, ['inst_cloud_1']);
  assert.equal(connected.has('inst_cloud_1'), false);

  // 401 clears stored session consistently on each authenticated mutation
  for (const fn of [
    () => svc.createPreAuthKey(),
    () => svc.renameInstance({ instanceId: 'inst_cloud_1', displayName: 'Y' }),
    () => svc.unbindInstance({ instanceId: 'inst_cloud_1' }),
    () => svc.revokeDevice({ deviceId: 'dev_other' }),
  ]) {
    force401 = false;
    await svc.verifyOtp({ email: 'otp@test.com', code: '123456' });
    assert.equal(await store.hasSecret('relay:account-session:v1'), true);
    force401 = true;
    const mutRes = await fn();
    assert.equal(mutRes.ok, false);
    assert.match(mutRes.error, /401|UNAUTHORIZED/);
    assert.equal(await store.hasSecret('relay:account-session:v1'), false);
  }
});

test('createSettingsRelayController handles OTP, bindingCode, rename, unbind, revokeDevice, and usage/devices mapping', async () => {
  let savedConfigs = [];
  const disconnectedInstances = [];
  const syncedPayloads = [];
  const state = { settingsGatewayId: '', profileName: 'default', lang: 'zh' };
  const baseUser = { userId: 'u_otp', email: 'otp@test.com', displayName: 'OTP User', policyId: 'pro', disabled: false, hasPassword: false, createdAtMs: 1 };
  const devicesInit = [{ deviceId: 'dev_1', userId: 'u_otp', instanceId: 'inst_c1', clientPubKeyHex: 'aa'.repeat(32), label: 'Laptop', revokedAtMs: null, revocationEpoch: 0 }];
  let currentDevices = devicesInit;
  const makeInst = (displayName) => ({
    instanceId: 'inst_c1', hostname: 'mac-studio', displayName, gwPubKeyHex: '22'.repeat(32),
    activePopId: 'pop-cn-1', standbyPopId: null, activePopRegion: 'cn-east', activePopHealthy: true,
    online: true, lastSeenMs: 1700000000000, devices: currentDevices,
  });
  const makeStatus = (instances) => ({
    loggedIn: true, controlPlaneUrl: 'https://cloud.hermesflux.com', user: baseUser,
    deviceId: 'dev_1', clientPubKeyHex: 'aa'.repeat(32),
    usage: { monthlyBytes: 2048, limitBytes: 102400 }, instances, devices: currentDevices,
  });
  const otpReqInputs = [];
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayRequestOtp: async (inp) => {
        otpReqInputs.push(inp);
        return { ok: true, expiresInSec: 300 };
      },
      relayVerifyOtp: async () => ({ ok: true, status: makeStatus([makeInst('Home Mac')]) }),
      relayCreatePreAuthKey: async ({ ttlSec }) => ({ ok: true, preAuthKey: 'pak_test_999', expiresAtMs: Date.now() + 60_000, ttlSec }),
      relayRenameInstance: async ({ displayName }) => ({ ok: true, status: makeStatus([makeInst(displayName)]) }),
      relayRevokeDevice: async () => { currentDevices = []; return { ok: true, status: makeStatus([makeInst('Studio Mac')]) }; },
      relayUnbindInstance: async () => ({ ok: true, status: makeStatus([]) }),
      relayDisconnectInstance: async (id) => { disconnectedInstances.push(id); return true; },
      relayLogout: async () => ({ ok: true }),
    }),
    getGatewayConfigs: () => savedConfigs,
    saveGatewayConfigs: (next) => { savedConfigs = [...next]; return { ok: true }; },
    syncConfiguredGateways: async (opts) => { syncedPayloads.push(opts); },
    connect: async () => {}, render: () => {},
    bootLog: { warn: () => {} }, showToast: () => {}, t: (k) => k,
  });

  assert.deepEqual(await ctrl.actions.onRelayRequestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'otp@test.com' }), { ok: true, expiresInSec: 300 });
  state.lang = 'en';
  assert.deepEqual(await ctrl.actions.onRelayRequestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'otp-en@test.com' }), { ok: true, expiresInSec: 300 });
  assert.equal(otpReqInputs[0]?.locale, 'zh-CN');
  assert.equal(otpReqInputs[1]?.locale, 'en-US');
  state.lang = 'zh';
  const otpVer = await ctrl.actions.onRelayVerifyOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'otp@test.com', code: '123456' });
  assert.equal(otpVer.ok, true);
  let snap = ctrl.getSnapshot();
  assert.equal(snap.status, 'signed_in');
  assert.deepEqual(snap.usage, { monthlyBytes: 2048, limitBytes: 102400 });
  assert.equal(snap.devices?.length, 1);
  assert.equal(snap.instances[0].displayName, 'Home Mac');
  assert.equal(snap.instances[0].online, true);
  assert.equal(snap.instances[0].lastSeenMs, 1700000000000);
  assert.equal(savedConfigs[0].name, 'Home Mac');

  const bindRes = await ctrl.actions.onRelayCreateBindingCode(600);
  assert.equal(bindRes.ok, true);
  assert.equal(ctrl.getSnapshot().bindingCode?.preAuthKey, 'pak_test_999');

  assert.equal((await ctrl.actions.onRelayRenameInstance('inst_c1', 'Studio Mac')).ok, true);
  assert.equal(ctrl.getSnapshot().instances[0].displayName, 'Studio Mac');
  assert.equal(savedConfigs[0].name, 'Studio Mac');

  assert.equal((await ctrl.actions.onRelayRevokeDevice('dev_1')).ok, true);
  assert.deepEqual(ctrl.getSnapshot().devices, []);

  assert.equal((await ctrl.actions.onRelayUnbindInstance('inst_c1')).ok, true);
  assert.deepEqual(disconnectedInstances, ['inst_c1']);
  assert.equal(savedConfigs.length, 0);
  assert.equal(ctrl.getSnapshot().instances.length, 0);
  assert.equal(syncedPayloads.some((p) => p.disconnectIds?.includes('relay_inst_c1')), true);

  await ctrl.actions.onRelayLogout();
  snap = ctrl.getSnapshot();
  assert.equal(snap.status, 'signed_out');
  assert.equal(snap.bindingCode, null);
});

test('DesktopRelayAccountService locks 4003 DEVICE_REVOKED against ensureConnected/connectInstance/openRpcSocket without rotating identity until reauthorizeThisDevice', async () => {
  const store = createMemorySecretStore();
  const gwPubKeyHex = '44'.repeat(32);
  let activeClients = 0; let revoked = false; let regCfg = null; let clientObj = null;
  const authCalls = []; const assignCalls = [];
  const uObj = { userId: 'u_rev', email: 'r@test.com', displayName: 'R', policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 };
  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/login')) return new Response(JSON.stringify({ ok: true, user: uObj, sessionToken: 'tok_r', expiresAtMs: Date.now() + 60_000 }), { status: 200 });
      if (u.endsWith('/v1/me')) {
        const stored = JSON.parse((await store.getSecret('relay:client-identity:v2:u_rev')) || 'null');
        const devs = stored ? [{ deviceId: stored.deviceId, userId: 'u_rev', instanceId: 'inst_rev', clientPubKeyHex: stored.pubKeyHex, label: 'win', revokedAtMs: revoked && stored.deviceId === authCalls[0] ? 1234 : null, revocationEpoch: revoked ? 1 : 0 }] : [];
        return new Response(JSON.stringify({ ok: true, user: uObj, quotaPolicy: {}, instances: [{ instanceId: 'inst_rev', hostname: 'gw-r', gwPubKeyHex, keyEpoch: 1, activePopId: 'pop-1', standbyPopId: null, activePopRegion: 'us', activePopHealthy: true, hasRelay: true, devices: devs }], devices: devs }), { status: 200 });
      }
      if (u.includes('/devices')) { const b = JSON.parse(String(init?.body || '{}')); authCalls.push(b.device_id); return new Response(JSON.stringify({ ok: true, device: { deviceId: b.device_id } }), { status: 200 }); }
      if (u.endsWith('/v1/scheduler/assign')) { const b = JSON.parse(String(init?.body || '{}')); assignCalls.push(b.device_id); return new Response(JSON.stringify({ primaryPop: { popId: 'pop-1', wsUrl: 'wss://pop1.example/ws', regionId: 'us' }, standbyPop: null, popTicketB64: 'AQID', popManifestB64: 'BAUG' }), { status: 200 }); }
      throw new RelayAccountError('unexpected', 500, 'ERR');
    },
  });
  const svc = createDesktopRelayAccountService({
    relayBridge: {
      manager: { getClient: () => clientObj, openRpcSocketForUrl: () => ({ readyState: 1, send() {}, close() {} }), disposeSession: () => { clientObj = null; activeClients = 0; return true; } },
      fetchImpl: globalThis.fetch, isRelayUrl: () => true, disposeAll: () => { clientObj = null; activeClients = 0; },
      registerSession: (cfg) => { regCfg = cfg; clientObj = { isConnected: () => !revoked && activeClients > 0, isRevoked: () => revoked, isDisplaced: () => false, connect: async () => { activeClients = 1; } }; return clientObj; },
    },
    getSecretStore: () => store, accountClient, hostname: 'win-rev',
  });
  const d1 = (await svc.login({ email: 'r@test.com', password: 'pw' })).status.deviceId;
  assert.equal((await svc.connectInstance({ instanceId: 'inst_rev', gwPubKeyHex })).ok, true);
  revoked = true; activeClients = 0; regCfg.onRevoked();
  assert.match((await svc.ensureConnected('https://inst_rev.relay.hermes.internal/api/model/options')).error || '', /DEVICE_REVOKED/);
  const connRes = await svc.connectInstance({ instanceId: 'inst_rev' });
  assert.equal(connRes.ok, false); assert.equal(connRes.code, 'DEVICE_REVOKED'); assert.equal(connRes.status, 403);
  assert.equal((await svc.connectInstance({ instanceId: 'inst_rev', forceRefreshPop: true })).code, 'DEVICE_REVOKED');
  const rpcEvents = []; svc.openRpcSocket('wss://inst_rev.relay.hermes.internal/api/ws', (ev) => rpcEvents.push(ev));
  await new Promise((r) => queueMicrotask(r));
  assert.ok(rpcEvents.some((e) => e.kind === 'close' && e.code === 4003 && e.reason === 'DEVICE_REVOKED'));
  assert.equal((await svc.getStatus()).deviceId, d1); assert.equal(JSON.parse(await store.getSecret('relay:client-identity:v2:u_rev')).deviceId, d1);
  assert.equal(activeClients, 0); assert.deepEqual(authCalls, [d1]); assert.deepEqual(assignCalls, [d1]);
  const reauth = await svc.reauthorizeThisDevice(); assert.equal(reauth.ok, true); assert.notEqual(reauth.status.deviceId, d1); revoked = false;
  assert.equal((await svc.connectInstance({ instanceId: 'inst_rev' })).ok, true); assert.equal(assignCalls.at(-1), reauth.status.deviceId);
});
