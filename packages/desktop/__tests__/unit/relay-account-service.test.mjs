import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import {
  createRelayAccountClient,
  RelayAccountError,
  RPC_SOCKET_READY_STATE,
} from '@hermes-flux/core';
import { createNodeBinaryWsTransport } from '../../dist/main/nodeBinaryWsTransport.mjs';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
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
  assert.equal(initial.clientPubKeyHex.length, 64);

  const loginRes = await svc.login({ email: 'u@test.com', password: 'pw' });
  assert.equal(loginRes.ok, true);
  assert.equal(loginRes.status.loggedIn, true);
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

  // RPC socket open -> message -> send -> error -> close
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
  const state = { settingsGatewayId: '', profileName: 'default' };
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
    applyLegacyGatewayDraft: () => {},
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
    applyLegacyGatewayDraft: () => {},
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
    applyLegacyGatewayDraft: () => {},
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
    applyLegacyGatewayDraft: () => {},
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
    applyLegacyGatewayDraft: () => {},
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
    applyLegacyGatewayDraft: () => {},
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
    applyLegacyGatewayDraft: () => {},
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
