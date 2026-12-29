import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import http from 'node:http';
import https from 'node:https';
import test from 'node:test';
import {
  generateX25519KeyPairRaw,
  bytesToHex,
  RelayAccountError,
  RelayTunnelManager,
} from '@hermes-flux/core';
import { createNodeBinaryWsTransport } from '../../dist/main/nodeBinaryWsTransport.mjs';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createDesktopMultiGatewayWiring } from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';

function createMemorySecretStore(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    _map: map,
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

function encodeServerFrame(opcode, payload, fin = true) {
  const len = payload.length;
  let hdrLen = 2;
  if (len >= 126 && len < 65536) hdrLen = 4;
  else if (len >= 65536) hdrLen = 10;
  const buf = Buffer.allocUnsafe(hdrLen + len);
  buf[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
  if (len < 126) {
    buf[1] = len;
  } else if (len < 65536) {
    buf[1] = 126;
    buf.writeUInt16BE(len, 2);
  } else {
    buf[1] = 127;
    buf.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(buf, hdrLen);
  return buf;
}

test('nodeBinaryWsTransport branches: default ports, wss branch, truncated 126/127 frames, close/destroy errors', async (t) => {
  // 1. Mocked http.request & https.request for deterministic port-80/443, non-upgrade, missing accept, and close error paths
  const mockRequests = [];
  t.mock.method(https, 'request', (opts) => {
    const req = new EventEmitter();
    req.end = () => {};
    req.destroy = () => {
      throw new Error('destroy failed');
    };
    mockRequests.push({ tls: true, opts, req });
    return req;
  });

  const wssTransport = createNodeBinaryWsTransport('wss://relay.example.com/ws');
  assert.equal(mockRequests[0].opts.port, 443);
  // Closing before open when req.destroy throws -> exercises catch on line 269
  wssTransport.close(1000, 'abort');
  // sendBinary after closed -> exercises early return on line 90
  wssTransport.sendBinary(new Uint8Array([1, 2, 3]));

  // Mocked http.request for port 80 default, missing Sec-WebSocket-Accept, HTTP response without statusCode, and socket.write throw on close
  const httpMocks = [];
  t.mock.method(http, 'request', (opts) => {
    const req = new EventEmitter();
    req.end = () => {};
    req.destroy = () => {};
    httpMocks.push({ opts, req });
    return req;
  });

  // 1a. Missing Sec-WebSocket-Accept header
  const tBadAccept = createNodeBinaryWsTransport('ws://example.com/ws');
  assert.equal(httpMocks[0].opts.port, 80);
  const errors1 = [];
  const closes1 = [];
  tBadAccept.onError((e) => errors1.push(e.message));
  tBadAccept.onClose((code, reason) => closes1.push({ code, reason }));
  let destroyedBadSock = false;
  httpMocks[0].req.emit(
    'upgrade',
    { headers: {} },
    {
      destroy() {
        destroyedBadSock = true;
      },
    },
    Buffer.alloc(0),
  );
  assert.equal(destroyedBadSock, true);
  assert.equal(closes1[0].code, 1002);

  // 1b. Non-upgrade HTTP response with undefined statusCode -> HTTP 0
  const tHttpResp = createNodeBinaryWsTransport('ws://example.com/ws');
  const errors2 = [];
  tHttpResp.onError((e) => errors2.push(e.message));
  tHttpResp.onClose(() => {});
  let resumed = false;
  httpMocks[1].req.emit('response', {
    statusCode: undefined,
    resume() {
      resumed = true;
    },
  });
  assert.equal(resumed, true);
  assert.match(errors2[0], /HTTP 0/);

  // 1c. Partial 126 & 127 frames, text frame (0x01), unknown opcode (0x03), and socket.write throw inside close()
  const tFrames = createNodeBinaryWsTransport('ws://example.com/ws');
  const received = [];
  tFrames.onBinaryMessage((d) => received.push(Buffer.from(d)));
  const acceptKey = crypto
    .createHash('sha1')
    .update(`${httpMocks[2].opts.headers['Sec-WebSocket-Key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest('base64');
  let sockDestroyedOnClose = false;
  const fakeSock = new EventEmitter();
  fakeSock.destroyed = false;
  fakeSock.write = () => {
    throw new Error('broken pipe');
  };
  fakeSock.end = () => {};
  fakeSock.destroy = () => {
    sockDestroyedOnClose = true;
  };
  httpMocks[2].req.emit('upgrade', { headers: { 'sec-websocket-accept': acceptKey } }, fakeSock, Buffer.alloc(0));

  // Split a 126-length frame header across chunks (< 4 bytes first)
  const payload126 = Buffer.alloc(200, 0x41);
  const frame126 = encodeServerFrame(0x01, payload126);
  fakeSock.emit('data', frame126.subarray(0, 3));
  fakeSock.emit('data', frame126.subarray(3));

  // Split a 127-length frame header across chunks (< 10 bytes first)
  const payload127 = Buffer.alloc(66_000, 0x42);
  const frame127 = encodeServerFrame(0x02, payload127);
  fakeSock.emit('data', frame127.subarray(0, 6));
  fakeSock.emit('data', frame127.subarray(6));

  // Unknown non-control opcode 0x03 (ignored cleanly)
  fakeSock.emit('data', encodeServerFrame(0x03, Buffer.from('x')));

  assert.equal(received.length, 2);
  assert.equal(received[0].length, 200);
  assert.equal(received[1].length, 66_000);

  // close() triggers socket.write throw -> catch calls socket.destroy()
  tFrames.close(1000, 'bye');
  assert.equal(sockDestroyedOnClose, true);
});

test('relayAccountService branches: pins, OTP challenge, route updates, upsertDirect, connectInstance edge cases, and RPC sockets', async () => {
  const gwKp1 = await generateX25519KeyPairRaw();
  const gwPub1 = bytesToHex(gwKp1.publicKeyRaw);
  const gwKp2 = await generateX25519KeyPairRaw();
  const gwPub2 = bytesToHex(gwKp2.publicKeyRaw);

  const store = createMemorySecretStore({
    'relay:pinned-gw-keys:v1': JSON.stringify({
      inst_legacy_str: gwPub1,
      inst_bad_obj: { gwPubKeyHex: 'not-hex', keyEpoch: 'bad' },
      inst_good: { gwPubKeyHex: gwPub1, keyEpoch: 2 },
    }),
  });

  const openSockets = [];
  let activeClients = new Map();
  let registeredCallbacks = null;
  let lastAssignReq = null;

  const fakeBridge = {
    manager: {
      getClient: (id) => activeClients.get(id),
      openRpcSocketForUrl: () => {
        const s = {
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send() {},
          close() {
            if (this._throwOnClose) throw new Error('close err');
          },
        };
        openSockets.push(s);
        return s;
      },
      disposeSession: (id) => {
        activeClients.delete(id.toLowerCase());
        return true;
      },
      clearPinnedGwKey: () => {},
    },
    registerSession(cfg) {
      registeredCallbacks = cfg;
      return {
        connect: async () => {
          activeClients.set(cfg.instanceId.toLowerCase(), { isConnected: () => true });
        },
      };
    },
    disposeAll() {
      activeClients.clear();
    },
  };

  let otpAttempt = 0;
  let getMeDevices = undefined;
  let logoutShouldThrow = false;
  let upsertShouldFail401 = false;
  let assignShouldFail401 = false;

  const fakeClient = {
    async login() {
      return {
        sessionToken: 'tok_1',
        expiresAtMs: Date.now() + 60_000,
        user: {
          userId: 'u1',
          email: 'a@b.com',
          displayName: 'A',
          policyId: 'default',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
      };
    },
    async getMe() {
      return {
        user: {
          userId: 'u1',
          email: 'a@b.com',
          displayName: 'A',
          policyId: 'default',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
        instances: [
          {
            instanceId: 'inst_good',
            hostname: 'h1',
            gwPubKeyHex: gwPub1,
            keyEpoch: 2,
            activePopId: 'pop1',
            activePopRegion: 'iad',
            activePopHealthy: true,
            devices: undefined,
          },
        ],
        usage: { monthlyBytes: 0, limitBytes: 100 },
        devices: getMeDevices,
      };
    },
    async requestOtp(req) {
      otpAttempt += 1;
      if (otpAttempt === 1) {
        throw new RelayAccountError(
          'CHALLENGE_REQUIRED',
          403,
          'CHALLENGE_REQUIRED',
          { challengeUrl: 'https://c.example.com', siteKey: 'sk', reason: 'turnstile' },
        );
      }
      if (req.turnstileToken === 'cancel-me') {
        const err = new Error('rate limit');
        err.status = 429;
        err.retryAfterSec = 15;
        throw err;
      }
      return { ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: 'req_1' };
    },
    async verifyOtp() {
      return this.login();
    },
    async createPreAuthKey() {
      return { preAuthKey: 'pak', expiresAtMs: 999, ttlSec: 60 };
    },
    async renameInstance() {},
    async updateInstanceRoutes() {},
    async upsertDirectInstance() {
      if (upsertShouldFail401) {
        const err = new Error('unauth');
        err.name = 'RelayAccountError';
        err.status = 401;
        throw err;
      }
      return { instanceId: 'inst_direct_new' };
    },
    async unbindInstance() {},
    async revokeUserDevice() {},
    async logout() {
      if (logoutShouldThrow) throw new Error('offline');
    },
    async authorizeDevice() {},
    async assignClientTicket(req) {
      lastAssignReq = req;
      if (assignShouldFail401) {
        throw new RelayAccountError('UNAUTHORIZED', 401, 'UNAUTHORIZED');
      }
      return {
        primaryPop: { popId: 'pop2', regionId: 'fra', wsUrl: 'wss://pop2.example.com' },
        popTicketB64: Buffer.from('ticket').toString('base64'),
      };
    },
  };

  let solveToken = 'solved_tok';
  const svc = createDesktopRelayAccountService({
    relayBridge: fakeBridge,
    getSecretStore: () => store,
    accountClient: fakeClient,
    appVersion: '0.1.4',
    solveOtpChallenge: async () => solveToken,
  });

  // upsertDirectInstance before login -> not logged in
  const unauthUpsert = await svc.upsertDirectInstance({ installId: 'i1', endpoints: [] });
  assert.equal(unauthUpsert.ok, false);

  // OTP challenge solved then succeeds; then cancelled challenge; then invalid controlPlaneUrl
  const otpOk = await svc.requestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.com', locale: 'en-US' });
  assert.equal(otpOk.ok, true);
  assert.equal(otpOk.requestTag, 'req_1');

  otpAttempt = 0;
  solveToken = '';
  const otpCancelled = await svc.requestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.com' });
  assert.equal(otpCancelled.error, 'CHALLENGE_CANCELLED');

  const otpBadUrl = await svc.requestOtp({ controlPlaneUrl: 'ftp://bad-scheme.example.com', email: 'a@b.com' });
  assert.equal(otpBadUrl.ok, false);

  // Login & run updateInstanceRoutes + upsertDirectInstance + revokeDevice
  await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.com', password: 'pw' });
  assert.equal((await svc.updateInstanceRoutes({ instanceId: 'inst_good', endpoints: [], routePolicy: 'auto' })).ok, true);
  assert.equal((await svc.upsertDirectInstance({ installId: 'i1', endpoints: [] })).ok, true);
  assert.equal((await svc.revokeDevice({ deviceId: 'd1' })).ok, true);

  // connectInstance with invalid gwPubKeyHex -> error
  const badHex = await svc.connectInstance({ instanceId: 'inst_good', gwPubKeyHex: 'xyz' });
  assert.equal(badHex.ok, false);

  // connectInstance valid -> succeeds, opens RPC socket, then triggers onRevoked & onTunnelInvalidated
  const connOk = await svc.connectInstance({ instanceId: 'inst_good' });
  assert.equal(connOk.ok, true);
  const events = [];
  const sid1 = svc.openRpcSocket('relay://inst_good.relay.hermes.local', (ev) => events.push(ev));
  const sid2 = svc.openRpcSocket('ws://not-synthetic.local', (ev) => events.push(ev));
  openSockets[0].onmessage({ data: 123 });
  openSockets[0].onclose(undefined);
  openSockets[1]._throwOnClose = true;
  // Trigger onRevoked for inst_good -> closes remaining sockets and locks inst_good until explicit recovery
  const sid3 = svc.openRpcSocket('relay://inst_good.relay.hermes.local', (ev) => events.push(ev));
  openSockets[2]._throwOnClose = true;
  registeredCallbacks?.onRevoked?.();
  registeredCallbacks?.onTunnelInvalidated?.();
  assert.ok(events.some((e) => e.kind === 'message' && e.data === '123'));
  assert.ok(events.some((e) => e.socketId === sid1 && e.kind === 'close'));
  assert.ok(sid2 > 0 && sid3 > 0);
  assert.equal((await svc.connectInstance({ instanceId: 'inst_good' })).code, 'DEVICE_REVOKED');

  // Reauthorize unlocks inst_good; forceRefreshPop then passes excludePopIds after an active pop was recorded
  assert.equal((await svc.reauthorizeThisDevice()).ok, true);
  svc.disconnectInstance('inst_good');
  await svc.connectInstance({ instanceId: 'inst_good' });
  const connRefresh = await svc.connectInstance({ instanceId: 'inst_good', forceRefreshPop: true });
  assert.equal(connRefresh.ok, true);
  assert.deepEqual(lastAssignReq.excludePopIds, ['pop2']);

  // unbindInstance cleans up pinned key; removing unpinned key is safe no-op
  await svc.unbindInstance({ instanceId: 'inst_good' });
  await svc.unbindInstance({ instanceId: 'inst_never_pinned' });

  // connectInstance throwing 401 deletes stored session
  assignShouldFail401 = true;
  const conn401 = await svc.connectInstance({ instanceId: 'inst_good', gwPubKeyHex: gwPub2, keyEpoch: 3 });
  assert.equal(conn401.ok, false);
  assert.equal(await store.getSecret('relay:account-session:v1'), null);
  assignShouldFail401 = false;

  // Re-login, test upsertDirectInstance 401 (with non-instance RelayAccountError shape), and logout throwing
  await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.com', password: 'pw' });
  upsertShouldFail401 = true;
  const upsert401 = await svc.upsertDirectInstance({ installId: 'i1', endpoints: [] });
  assert.equal(upsert401.ok, false);
  logoutShouldThrow = true;
  openSockets[1].onclose({ code: 1000, reason: 'done' });
  const sid4 = svc.openRpcSocket('ws://another.local', () => {});
  openSockets[openSockets.length - 1]._throwOnClose = true;
  assert.equal((await svc.logout()).ok, true);
  assert.ok(sid4 > 0);
});

test('relayAccountService per-userId identity isolation, v1 adoption, real device label with OS, and reauthorizeThisDevice', async () => {
  const store = createMemorySecretStore();
  const registeredCalls = [];
  const mockClient = {
    async login({ email }) {
      return {
        sessionToken: `tok-${email}`,
        expiresAtMs: Date.now() + 3600_000,
        user: { userId: email === 'alice@b.com' ? 'usr_alice' : 'usr_bob', email, displayName: null, policyId: 'free', disabled: false, createdAtMs: 1 },
      };
    },
    async requestOtp() { return { ok: true, expiresInSec: 300, retryAfterSec: 60 }; },
    async verifyOtp() { throw new Error('unused'); },
    async logout() { return { ok: true }; },
    async getMe({ sessionToken }) {
      return {
        user: { userId: sessionToken === 'tok-alice@b.com' ? 'usr_alice' : 'usr_bob', email: 'a@b.com', displayName: null, policyId: 'free', disabled: false, createdAtMs: 1 },
        instances: [{
          instanceId: 'inst_1',
          installId: 'install_1',
          hostname: 'gw1',
          displayName: 'GW1',
          gwPubKeyHex: '11'.repeat(32),
          keyEpoch: 1,
          activePopId: 'pop1',
          activePopRegion: 'cn',
          activePopHealthy: true,
          deviceCount: 1,
          hasRelay: true,
        }],
        devices: [],
      };
    },
    async authorizeDevice(input) {
      registeredCalls.push(input);
      return { ok: true, device: { deviceId: input.deviceId, userId: 'u', instanceId: input.instanceId, clientPubKeyHex: input.clientPubKeyHex, label: input.label, revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket() {
      return { primaryPop: { popId: 'pop1', regionId: 'cn', wsUrl: 'wss://pop1.example' }, popTicketB64: 'dGs=' };
    },
    async createPreAuthKey() { return { preAuthKey: 'k', expiresAtMs: Date.now() + 1000 }; },
    async renameInstance() { return { ok: true }; },
    async updateInstanceRoutes() { return { ok: true, endpoints: [], routePolicy: 'auto' }; },
    async upsertDirectInstance() { return { ok: true }; },
    async unbindInstance() { return { ok: true }; },
    async revokeDevice() { return { ok: true, deviceId: 'd', revocationEpoch: 1 }; },
    async deleteDevice() { return { ok: true }; },
  };
  const svc = createDesktopRelayAccountService({
    relayBridge: {
      ensureRelayTunnel: async () => {},
      openRpcSocket: () => 1,
      disconnectInstance: () => {},
      disconnectAll: () => {},
      disposeAll: () => {},
    },
    accountClient: mockClient,
    getSecretStore: () => store,
    hostname: 'StudioMac',
    platform: 'darwin',
  });

  const loginAlice = await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'alice@b.com', password: 'pw' });
  const devAlice1 = loginAlice.status?.deviceId;
  assert.match(String(devAlice1 || ''), /^[0-9a-f]{24}$/);
  assert.ok(await store.getSecret('relay:client-identity:v2:usr_alice'));

  // Re-authorize rotates deviceId cleanly
  assert.equal(typeof svc.reauthorizeThisDevice, 'function');
  const reauthRes = await svc.reauthorizeThisDevice();
  assert.equal(reauthRes.ok, true);
  assert.notEqual(reauthRes.status?.deviceId, devAlice1);

  await svc.logout();
  const loginBob = await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'bob@b.com', password: 'pw' });
  const devBob = loginBob.status?.deviceId;
  assert.notEqual(devBob, reauthRes.status?.deviceId);
  assert.ok(await store.getSecret('relay:client-identity:v2:usr_bob'));

  await svc.connectInstance({ instanceId: 'inst_1' }).catch(() => {});
  assert.ok(registeredCalls.length >= 1);
  assert.equal(registeredCalls[0].label, 'StudioMac (macOS)');
  assert.equal(registeredCalls[0].platform, 'darwin');
});

test('TC-RLY-U-07: Desktop relayAccountService rotates revoked v2 from instances[*].devices, guards partial revoke, and handles SESSION_DEVICE_MISMATCH & 500', async () => {
  const store = createMemorySecretStore();
  let instancesMode = 'active';
  let authMode = 'ok';
  let logoutCalls = 0;
  const authHistory = [];
  const gwKp = await generateX25519KeyPairRaw();
  const gwHex = bytesToHex(gwKp.publicKeyRaw);

  const mockClient = {
    async login() {
      return {
        sessionToken: 'tok-u7',
        expiresAtMs: Date.now() + 3600_000,
        user: { userId: 'usr_u7', email: 'u7@b.com', displayName: null, policyId: 'pro', disabled: false, createdAtMs: 1 },
      };
    },
    async requestOtp() { return { ok: true, expiresInSec: 300 }; },
    async verifyOtp() { throw new Error('unused'); },
    async logout() { logoutCalls += 1; return { ok: true }; },
    async getMe() {
      const storedRaw = await store.getSecret('relay:client-identity:v2:usr_u7');
      const stored = storedRaw ? JSON.parse(storedRaw) : null;
      const devEntry = (instId, revokedAtMs) => ({
        deviceId: stored?.deviceId ?? 'dev_missing',
        userId: 'usr_u7',
        instanceId: instId,
        clientPubKeyHex: stored?.pubKeyHex ?? '00'.repeat(32),
        label: 'TestMac',
        revokedAtMs,
        revocationEpoch: revokedAtMs ? 1 : 0,
      });
      if (instancesMode === 'inst-revoked') {
        // Real Control Plane shape: top-level devices filters out revoked entries!
        return {
          user: { userId: 'usr_u7', email: 'u7@b.com', displayName: null, policyId: 'pro', disabled: false, createdAtMs: 1 },
          instances: [{
            instanceId: 'inst_1',
            installId: 'install_u7',
            hostname: 'gw1',
            displayName: 'GW1',
            gwPubKeyHex: gwHex,
            keyEpoch: 1,
            activePopId: 'pop1',
            activePopRegion: 'us',
            activePopHealthy: true,
            hasRelay: true,
            devices: [devEntry('inst_1', 9999)],
          }],
          devices: [],
        };
      }
      if (instancesMode === 'partial-revoked') {
        return {
          user: { userId: 'usr_u7', email: 'u7@b.com', displayName: null, policyId: 'pro', disabled: false, createdAtMs: 1 },
          instances: [
            {
              instanceId: 'inst_1',
              installId: 'install_u7a',
              hostname: 'gw1',
              gwPubKeyHex: gwHex,
              keyEpoch: 1,
              activePopId: 'pop1',
              activePopRegion: 'us',
              activePopHealthy: true,
              hasRelay: true,
              devices: [devEntry('inst_1', 9999)],
            },
            {
              instanceId: 'inst_2',
              installId: 'install_u7b',
              hostname: 'gw2',
              gwPubKeyHex: gwHex,
              keyEpoch: 1,
              activePopId: 'pop1',
              activePopRegion: 'us',
              activePopHealthy: true,
              hasRelay: true,
              devices: [devEntry('inst_2', null)],
            },
          ],
          devices: [],
        };
      }
      return {
        user: { userId: 'usr_u7', email: 'u7@b.com', displayName: null, policyId: 'pro', disabled: false, createdAtMs: 1 },
        instances: [{
          instanceId: 'inst_1',
          installId: 'install_u7',
          hostname: 'gw1',
          displayName: 'GW1',
          gwPubKeyHex: gwHex,
          keyEpoch: 1,
          activePopId: 'pop1',
          activePopRegion: 'us',
          activePopHealthy: true,
          hasRelay: true,
          devices: stored ? [devEntry('inst_1', null)] : [],
        }],
        devices: stored ? [devEntry('inst_1', null)] : [],
      };
    },
    async authorizeDevice(input) {
      authHistory.push({ ...input });
      if (authMode === 'mismatch') {
        throw new RelayAccountError('HTTP 403: SESSION_DEVICE_MISMATCH', 403, 'SESSION_DEVICE_MISMATCH');
      }
      if (authMode === '500') {
        throw new RelayAccountError('HTTP 500: Internal error', 500, 'INTERNAL_ERROR');
      }
      if (authMode === '401') {
        throw new RelayAccountError('HTTP 401: Unauthorized', 401, 'UNAUTHORIZED');
      }
      return { ok: true, device: { deviceId: input.deviceId, userId: 'usr_u7', instanceId: input.instanceId, clientPubKeyHex: input.clientPubKeyHex, label: input.label, revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket() {
      return { primaryPop: { popId: 'pop1', regionId: 'us', wsUrl: 'wss://pop1.example' }, popTicketB64: 'dGs=' };
    },
    async createPreAuthKey() { return { preAuthKey: 'k', expiresAtMs: Date.now() + 1000 }; },
    async renameInstance() { return { ok: true }; },
    async updateInstanceRoutes() { return { ok: true, endpoints: [], routePolicy: 'auto' }; },
    async upsertDirectInstance() { return { ok: true }; },
    async unbindInstance() { return { ok: true }; },
    async revokeUserDevice() { return { ok: true }; },
  };

  const svc = createDesktopRelayAccountService({
    relayBridge: {
      manager: { getClient: () => null, disposeSession: () => false, clearPinnedGwKey: () => {} },
      registerSession: () => ({
        isConnected: () => false,
        connect: async () => {
          throw new Error('CONNECT_FAILED: UNAUTHORIZED_CLIENT');
        },
        dispose: () => {},
      }),
      isRelayUrl: () => true,
      disposeAll: () => {},
    },
    accountClient: mockClient,
    getSecretStore: () => store,
    hostname: 'TestHost',
    platform: 'linux',
  });

  // 1) Initial login persists v2
  const firstLogin = await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u7@b.com', password: 'pw' });
  const d1 = firstLogin.status?.deviceId;
  assert.match(String(d1 || ''), /^[0-9a-f]{24}$/);

  // 2) Partial revoke preserves d1 across getStatus
  instancesMode = 'partial-revoked';
  const stPartial = await svc.getStatus();
  assert.equal(stPartial.deviceId, d1);

  // 3) Full revoke only in instances[*].devices rotates d1 -> d2 after logout + login
  await svc.logout();
  instancesMode = 'inst-revoked';
  const secondLogin = await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u7@b.com', password: 'pw' });
  const d2 = secondLogin.status?.deviceId;
  assert.notEqual(d2, d1);
  assert.match(String(d2 || ''), /^[0-9a-f]{24}$/);

  // 4) connectInstance hitting UNAUTHORIZED_CLIENT must NOT auto-rotate d2
  instancesMode = 'active';
  const connFail = await svc.connectInstance({ instanceId: 'inst_1' });
  assert.equal(connFail.ok, false);
  assert.match(connFail.error || '', /UNAUTHORIZED_CLIENT/);
  assert.equal(JSON.parse(await store.getSecret('relay:client-identity:v2:usr_u7')).deviceId, d2);

  // 5) reauthorizeThisDevice when all relay instances return 500 -> returns ok: false (never swallows into ok: true)
  authMode = '500';
  const fail500 = await svc.reauthorizeThisDevice();
  assert.equal(fail500.ok, false);
  assert.match(fail500.error || '', /HTTP 500/);

  // 6) reauthorizeThisDevice on 403 SESSION_DEVICE_MISMATCH -> calls logout, clears session, preserves rotated v2 identity, returns signed-out status
  authMode = 'mismatch';
  const mismatchBefore = logoutCalls;
  const mismatchRes = await svc.reauthorizeThisDevice();
  assert.equal(mismatchRes.ok, false);
  assert.equal(logoutCalls, mismatchBefore + 1);
  assert.equal(await store.getSecret('relay:account-session:v1'), null);
  const rotatedD3 = JSON.parse(await store.getSecret('relay:client-identity:v2:usr_u7')).deviceId;
  assert.notEqual(rotatedD3, d2);
  assert.equal(mismatchRes.status?.loggedIn, false);
  assert.equal(mismatchRes.status?.deviceId, rotatedD3);

  // Next login reuses rotatedD3 when authorizeDevice succeeds
  authMode = 'ok';
  authHistory.length = 0;
  await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u7@b.com', password: 'pw' });
  await svc.connectInstance({ instanceId: 'inst_1' });
  assert.equal(authHistory.at(-1)?.deviceId, rotatedD3);

  // 7) 401 on mutation clears session and returns signed-out status
  authMode = '401';
  const err401 = await svc.reauthorizeThisDevice();
  assert.equal(err401.ok, false);
  assert.equal(err401.status?.loggedIn, false);
  assert.equal(await store.getSecret('relay:account-session:v1'), null);

  // 8) Invalid v2 identity + non-401 mutation error branch coverage
  await store.setSecret('relay:client-identity:v2:usr_u7', JSON.stringify({ deviceId: 'bad' }));
  await store.setSecret('relay:account-session:v1', JSON.stringify({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    sessionToken: 'tok_u7',
    userId: 'usr_u7',
    email: 'u7@b.com',
    displayName: null,
    policyId: 'pro',
    expiresAtMs: Date.now() + 60_000,
  }));
  const invalidCached = await svc.getCachedStatus();
  assert.equal(invalidCached.deviceId, '');
  mockClient.createPreAuthKey = async () => {
    throw 'preauth non-Error string';
  };
  const non401 = await svc.createPreAuthKey();
  assert.equal(non401.ok, false);
  assert.equal(non401.status, undefined);
});

test('DesktopRelayAccountService prevents silent D1->D2 rotation in connectInstance, unlocks 4003 on fresh login/verifyOtp, and locks 4009 auto-reconnect while allowing manual reclaim', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const gwHex = bytesToHex(gwKp.publicKeyRaw);
  const store = createMemorySecretStore();
  let mode = 'active';
  let revokedD1 = '';
  let authFail500 = false;
  const authCalls = [];
  const assignCalls = [];
  const clients = new Map();

  const mockClient = {
    async login() {
      return {
        sessionToken: 'tok_lock',
        expiresAtMs: Date.now() + 3600_000,
        user: { userId: 'u_lock', email: 'lock@test.com', displayName: null, policyId: 'pro', disabled: false, createdAtMs: 1 },
      };
    },
    async verifyOtp() {
      return this.login();
    },
    async logout() {
      return { ok: true };
    },
    async getMe() {
      const stored = JSON.parse((await store.getSecret('relay:client-identity:v2:u_lock')) || 'null');
      const devEntry = (instId, revokedAtMs) => ({
        deviceId: stored?.deviceId ?? 'missing',
        userId: 'u_lock',
        instanceId: instId,
        clientPubKeyHex: stored?.pubKeyHex ?? '00'.repeat(32),
        label: 'Test',
        revokedAtMs,
        revocationEpoch: revokedAtMs ? 1 : 0,
      });
      const isD1 = stored?.deviceId === revokedD1;
      const inst1Devs = stored ? [devEntry('inst_1', isD1 && (mode === 'global-revoked' || mode === 'inst1-revoked') ? 9999 : null)] : [];
      const inst2Devs = stored ? [devEntry('inst_2', isD1 && mode === 'global-revoked' ? 9999 : null)] : [];
      return {
        user: { userId: 'u_lock', email: 'lock@test.com', displayName: null, policyId: 'pro', disabled: false, createdAtMs: 1 },
        instances: [
          { instanceId: 'inst_1', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: inst1Devs },
          { instanceId: 'inst_2', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: inst2Devs },
        ],
        devices: mode === 'global-revoked' ? [] : inst2Devs,
      };
    },
    async authorizeDevice(input) {
      if (authFail500) throw new RelayAccountError('HTTP 500: fail', 500, 'INTERNAL');
      authCalls.push({ instanceId: input.instanceId, deviceId: input.deviceId });
      return { ok: true, device: { deviceId: input.deviceId } };
    },
    async assignClientTicket(input) {
      assignCalls.push({ instanceId: input.instanceId, deviceId: input.deviceId });
      return { primaryPop: { popId: 'pop1', regionId: 'us', wsUrl: 'wss://pop1.example' }, popTicketB64: 'AQID' };
    },
  };

  const makeBridge = () => ({
    manager: {
      getClient: (id) => clients.get(id.toLowerCase()),
      openRpcSocketForUrl: () => ({ readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }),
      disposeSession: (id) => clients.delete(id.toLowerCase()),
      clearPinnedGwKey: () => {},
    },
    registerSession(cfg) {
      const key = cfg.instanceId.toLowerCase();
      const c = {
        cfg,
        connected: false,
        revoked: false,
        displaced: false,
        isConnected() { return this.connected && !this.revoked && !this.displaced; },
        isRevoked() { return this.revoked; },
        isDisplaced() { return this.displaced; },
        async connect() { this.connected = true; },
      };
      clients.set(key, c);
      return c;
    },
    disposeAll() {
      clients.clear();
    },
  });

  // 1) Cold-start connectInstance & openRpcSocket without gwPubKeyHex when D1 is revoked globally -> fails closed with 4003, zero rotation
  const svc1 = createDesktopRelayAccountService({ relayBridge: makeBridge(), getSecretStore: () => store, accountClient: mockClient });
  revokedD1 = (await svc1.login({ email: 'lock@test.com', password: 'pw' })).status.deviceId;
  mode = 'global-revoked';
  const svcColdRpc = createDesktopRelayAccountService({ relayBridge: makeBridge(), getSecretStore: () => store, accountClient: mockClient });
  const coldRpcEvents = [];
  await new Promise((resolve) => {
    svcColdRpc.openRpcSocket('wss://inst_1.relay.hermes.internal/api/ws', (ev) => {
      coldRpcEvents.push(ev);
      if (ev.kind === 'close') resolve();
    });
  });
  assert.ok(coldRpcEvents.some((e) => e.kind === 'close' && e.code === 4003 && e.reason === 'DEVICE_REVOKED'));
  const svcCold = createDesktopRelayAccountService({ relayBridge: makeBridge(), getSecretStore: () => store, accountClient: mockClient });
  const coldGlobal = await svcCold.connectInstance({ instanceId: 'inst_1' });
  assert.equal(coldGlobal.ok, false);
  assert.equal(coldGlobal.code, 'DEVICE_REVOKED');
  assert.equal(coldGlobal.status, 403);
  assert.equal(JSON.parse(await store.getSecret('relay:client-identity:v2:u_lock')).deviceId, revokedD1);
  assert.equal(authCalls.length, 0);
  assert.equal(assignCalls.length, 0);

  // 2) Cold-start per-instance revocation (revoked on inst_1, active on inst_2) -> locks inst_1 only, inst_2 connects
  mode = 'inst1-revoked';
  const svcPartial = createDesktopRelayAccountService({ relayBridge: makeBridge(), getSecretStore: () => store, accountClient: mockClient });
  const partial1 = await svcPartial.connectInstance({ instanceId: 'inst_1' });
  assert.equal(partial1.ok, false);
  assert.equal(partial1.code, 'DEVICE_REVOKED');
  const partial2 = await svcPartial.connectInstance({ instanceId: 'inst_2' });
  assert.equal(partial2.ok, true);
  assert.equal(JSON.parse(await store.getSecret('relay:client-identity:v2:u_lock')).deviceId, revokedD1);

  // 3) Failed reauthorizeThisDevice (500) does NOT unlock revoked instance; fresh login() cleanly disposes revoked client, rotates D1->D2, and unlocks
  mode = 'global-revoked';
  const c2 = clients.get('inst_2');
  c2.revoked = true;
  c2.connected = false;
  c2.cfg.onRevoked();
  authFail500 = true;
  assert.equal((await svcPartial.reauthorizeThisDevice()).ok, false);
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_2' })).code, 'DEVICE_REVOKED');
  authFail500 = false;
  const freshLogin = await svcPartial.login({ email: 'lock@test.com', password: 'pw' });
  assert.equal(freshLogin.ok, true);
  const d2 = freshLogin.status.deviceId;
  assert.notEqual(d2, revokedD1);
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_2' })).ok, true);

  // 4) 4009 SESSION_DISPLACED locks ensureConnected & openRpcSocket, while explicit connectInstance (manual reclaim) succeeds
  const c2Live = clients.get('inst_2');
  const authBefore4009 = authCalls.length;
  const assignBefore4009 = assignCalls.length;
  c2Live.displaced = true;
  c2Live.connected = false;
  c2Live.cfg.onDisplaced();
  const ensure4009 = await svcPartial.ensureConnected('https://inst_2.relay.hermes.internal/api/status');
  assert.equal(ensure4009.ok, false);
  assert.match(ensure4009.error || '', /4009 SESSION_DISPLACED/);
  const rpc4009Events = [];
  svcPartial.openRpcSocket('wss://inst_2.relay.hermes.internal/api/ws', (ev) => rpc4009Events.push(ev));
  await new Promise((r) => queueMicrotask(r));
  assert.ok(rpc4009Events.some((e) => e.kind === 'close' && e.code === 4009 && e.reason === 'SESSION_DISPLACED'));
  assert.equal(authCalls.length, authBefore4009);
  assert.equal(assignCalls.length, assignBefore4009);
  // Manual reclaim via connectInstance succeeds and unlocks passive ensureConnected
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_2' })).ok, true);
  assert.equal((await svcPartial.ensureConnected('https://inst_2.relay.hermes.internal/api/status')).ok, true);

  // 5) verifyOtp also cleanly unlocks a revoked instance
  const c2Rev = clients.get('inst_2');
  c2Rev.revoked = true;
  c2Rev.connected = false;
  c2Rev.cfg.onRevoked();
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_2' })).code, 'DEVICE_REVOKED');
  const otpRes = await svcPartial.verifyOtp({ email: 'lock@test.com', code: '123456' });
  assert.equal(otpRes.ok, true);
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_2' })).ok, true);
});

test('DesktopRelayAccountService Round 2 regression: passive status non-rotation (P1-1), supplied-key & pin-refresh partial revocation (P1-2), wakeSlot online non-reclaim (P1-3), and 401 stale client teardown (P1-4)', async () => {
  const gwA = '44'.repeat(32);
  const gwA2 = '55'.repeat(32);
  const idA = 'inst_a';
  const idB = 'inst_b';
  const urlA = 'https://inst_a.relay.hermes.internal';
  const v2Key = 'relay:client-identity:v2:u_r2';
  const creds = { email: 'r2@example.invalid', password: 'pw' };

  async function setupFixture() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
    const state = {
      counts,
      mode: 'active',
      meError: 0,
      gwOverride: '',
      failTunnel: false,
      d1: null,
    };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === v2Key) counts.writes += 1; db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
      async hasSecret(k) { return db.has(k); },
      async listSecretKeys() { return Array.from(db.keys()); },
      getFailedDecryptKeys() { return []; },
      async getSecretWithStatus(k) { return db.has(k) ? { status: 'ok', value: db.get(k) } : { status: 'missing' }; },
    };
    const user = { userId: 'u_r2', email: creds.email, displayName: 'R2', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 };
    const accountClient = {
      async login() { return { ok: true, user, sessionToken: 'tok_r2', expiresAtMs: Date.now() + 60_000 }; },
      async verifyOtp() { return this.login(); },
      async logout() { return { ok: true }; },
      async getMe() {
        counts.me += 1;
        if (state.meError) throw new RelayAccountError('expired', state.meError, 'UNAUTHORIZED');
        const instances = [idA, idB].map((instanceId) => ({
          instanceId,
          gwPubKeyHex: state.gwOverride || gwA,
          keyEpoch: state.gwOverride ? 2 : 1,
          hasRelay: true,
          devices: !state.d1
            ? []
            : [{
                deviceId: state.d1.deviceId,
                clientPubKeyHex: state.d1.pubKeyHex,
                instanceId,
                userId: 'u_r2',
                label: 'desk',
                revocationEpoch: 1,
                revokedAtMs: state.mode === 'global' || (state.mode === 'partial' && instanceId === idA) ? 123 : null,
              }],
        }));
        return { ok: true, user, quotaPolicy: {}, devices: [], instances };
      },
      async authorizeDevice() { counts.auth += 1; return { ok: true }; },
      async assignClientTicket() {
        counts.tickets += 1;
        return { primaryPop: { popId: 'p1', regionId: 'us', wsUrl: 'wss://pop.example.invalid' }, popTicketB64: 'AQID' };
      },
    };
    const manager = new RelayTunnelManager();
    const clientStates = new Map();
    const bridge = {
      manager,
      disposeAll: () => manager.disposeAll(),
      registerSession(cfg) {
        const c = manager.registerSession(cfg);
        const cs = { code: 0, connected: false, cfg };
        clientStates.set(c, cs);
        c.isConnected = () => cs.connected && !cs.code;
        c.isRevoked = () => cs.code === 4003;
        c.isDisplaced = () => cs.code === 4009;
        c.connect = async () => {
          if (state.failTunnel) throw new Error('network');
          cs.connected = true;
        };
        return c;
      },
    };
    const create = () => createDesktopRelayAccountService({ getSecretStore: () => store, accountClient, relayBridge: bridge });
    const svc = create();
    assert.equal((await svc.login(creds)).ok, true);
    const readV2 = () => JSON.parse(db.get(v2Key));
    state.d1 = readV2();
    const kick = (code) => {
      const cs = clientStates.get(manager.getClient(idA));
      cs.code = code;
      cs.cfg[code === 4003 ? 'onRevoked' : 'onDisplaced']();
    };
    const reset = () => { counts.me = 0; counts.auth = 0; counts.tickets = 0; counts.writes = 0; };
    return { ...state, state, db, svc, manager, create, kick, readV2, reset };
  }

  // P1-1: Cold-start passive getStatus & refreshInstances keep D1 (0 v2 writes) and block subsequent connect
  for (const method of ['getStatus', 'refreshInstances']) {
    const f = await setupFixture();
    f.state.mode = 'global';
    f.reset();
    const cold = f.create();
    await cold[method]();
    assert.equal(f.counts.me, 1);
    assert.equal(f.counts.writes, 0);
    assert.equal(f.readV2().deviceId, f.d1.deviceId);
    const conn = await cold.connectInstance({ instanceId: idA });
    assert.equal(conn.ok, false);
    assert.equal(conn.code, 'DEVICE_REVOKED');
    assert.equal(f.counts.auth, 0);
    assert.equal(f.counts.tickets, 0);
    assert.equal(f.counts.writes, 0);
  }

  // P1-2: Partial revocation observed via passive status blocks supplied-key A (0 me/auth/tickets/writes), allows B;
  // changed-pin higher-epoch A without prior status also observes revocation via pin-refresh getMe (1 me, 0 auth/tickets/writes)
  {
    const f = await setupFixture();
    f.state.mode = 'partial';
    await f.svc.getStatus();
    f.reset();
    const resA = await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA });
    assert.equal(resA.ok, false);
    assert.equal(resA.code, 'DEVICE_REVOKED');
    assert.deepEqual(f.counts, { me: 0, auth: 0, tickets: 0, writes: 0 });
    const resB = await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA });
    assert.equal(resB.ok, true);
    assert.equal(f.counts.writes, 0);
  }
  {
    const f = await setupFixture();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    f.svc.disconnectInstance(idA);
    f.state.gwOverride = gwA2;
    f.state.mode = 'partial';
    const cold = f.create();
    f.reset();
    const resPin = await cold.connectInstance({ instanceId: idA, gwPubKeyHex: gwA2 });
    assert.equal(resPin.ok, false);
    assert.equal(resPin.code, 'DEVICE_REVOKED');
    assert.deepEqual(f.counts, { me: 1, auth: 0, tickets: 0, writes: 0 });
  }

  // P1-3: Network change wakeSlot('g', 'online') must NOT reclaim 4009; failed manual reclaim keeps lock; successful manual reclaim clears it
  {
    const f = await setupFixture();
    const api = {
      relayConnectInstance: (req) => f.svc.connectInstance(req),
      authenticateGateway: async (req) => ({ ok: true, ticket: 'tk', latency: req.url === urlA ? 180 : 1, installId: 'ins_r2' }),
    };
    const socketFactory = () => {
      const sock = {
        readyState: 0,
        send(raw) {
          const { id } = JSON.parse(raw);
          if (id != null) queueMicrotask(() => sock.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }) }));
        },
        close() { sock.readyState = 3; sock.onclose?.({ code: 1000, reason: 'closed' }); },
      };
      queueMicrotask(() => { sock.readyState = 1; sock.onopen?.(); });
      return sock;
    };
    const rt = createMultiGatewayRuntime({
      getDesktopApi: () => api,
      resolvePassword: async () => 'pw',
      socketFactory,
      enableHeartbeat: false,
      enableLifecycleWake: false,
    });
    try {
      rt.syncGateways([{
        id: 'g',
        name: 'g',
        url: 'http://192.168.1.10:8000',
        enabled: true,
        username: 'u',
        installId: 'ins_r2',
        routePolicy: 'auto',
        endpoints: [{ id: 'lan', kind: 'lan', url: 'http://192.168.1.10:8000', enabled: true }],
        relay: { instanceId: idA, gwPubKey: gwA, keyEpoch: 1 },
      }]);
      assert.equal(await rt.connectGateway('g'), true);
      await new Promise((r) => setImmediate(r));
      assert.equal(rt.getSlot('g').connected, true);
      f.kick(4009);
      f.reset();
      assert.equal((await f.svc.ensureConnected(urlA)).ok, false);
      assert.equal(await rt.wakeSlot('g', 'online'), 'alive');
      await new Promise((r) => setImmediate(r));
      assert.deepEqual(f.counts, { me: 0, auth: 0, tickets: 0, writes: 0 });
      assert.equal((await f.svc.ensureConnected(urlA)).ok, false);

      // Failed manual reclaim keeps 4009 locked; successful manual reclaim clears it
      f.state.failTunnel = true;
      assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, false);
      assert.equal((await f.svc.ensureConnected(urlA)).ok, false);
      f.state.failTunnel = false;
      f.reset();
      assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
      assert.equal(f.counts.tickets, 1);
      assert.equal((await f.svc.ensureConnected(urlA)).ok, true);
    } finally {
      rt.dispose();
    }
  }

  // P1-4: 4003 -> passive 401 -> fresh login -> connect succeeds (disposes stale manager client, preserves pins & rotates D1->D2);
  // 4009 -> passive 401 -> verifyOtp -> ensureConnected succeeds
  {
    const f = await setupFixture();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    const oldClient = f.manager.getClient(idA);
    f.kick(4003);
    f.state.mode = 'global';
    f.state.meError = 401;
    assert.equal((await f.svc.getStatus()).loggedIn, false);
    assert.equal(f.manager.getClient(idA), undefined);
    assert.equal(f.readV2().deviceId, f.d1.deviceId);
    assert.ok(f.db.has('relay:pinned-gw-keys:v1'));
    f.state.meError = 0;
    assert.equal((await f.svc.login(creds)).ok, true);
    assert.notEqual(f.readV2().deviceId, f.d1.deviceId);
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    assert.notEqual(f.manager.getClient(idA), oldClient);
  }
  {
    const f = await setupFixture();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    f.kick(4009);
    f.state.meError = 401;
    assert.equal((await f.svc.getStatus()).loggedIn, false);
    assert.equal(f.manager.getClient(idA), undefined);
    f.state.meError = 0;
    assert.equal((await f.svc.verifyOtp({ email: creds.email, code: '123456' })).ok, true);
    assert.equal((await f.svc.ensureConnected(urlA)).ok, true);
  }
});

test('Desktop Round 3 regression: connected status-first 4003 teardown (R2-1), in-flight revocation/401 cancellation (R2-2), partial-login & v1-migration locks (R2-3), and settings sync 4009 non-reclaim (R2-4)', async () => {
  const gwA = '44'.repeat(32);
  const idA = 'inst_a';
  const idB = 'inst_b';
  const urlA = 'https://inst_a.relay.hermes.internal';
  const wsA = 'wss://inst_a.relay.hermes.internal/api/ws';
  const v2Key = 'relay:client-identity:v2:u_r3';
  const creds = { email: 'r3@example.invalid', password: 'pw' };
  const tick = () => new Promise((r) => setImmediate(r));

  async function setupFixture() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
    const state = { counts, mode: 'active', meError: 0, d1: null };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === v2Key) counts.writes += 1; db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
      async hasSecret(k) { return db.has(k); },
      async listSecretKeys() { return Array.from(db.keys()); },
      getFailedDecryptKeys() { return []; },
      async getSecretWithStatus(k) { return db.has(k) ? { status: 'ok', value: db.get(k) } : { status: 'missing' }; },
    };
    const user = { userId: 'u_r3', email: creds.email, displayName: 'R3', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 };
    const accountClient = {
      async login() { return { ok: true, user, sessionToken: 'tok_r3', expiresAtMs: Date.now() + 60_000 }; },
      async verifyOtp() { return this.login(); },
      async logout() { return { ok: true }; },
      async getMe() {
        counts.me += 1;
        if (state.meError) throw new RelayAccountError('expired', state.meError, 'UNAUTHORIZED');
        const instances = [idA, idB].map((instanceId) => ({
          instanceId,
          gwPubKeyHex: gwA,
          keyEpoch: 1,
          hasRelay: true,
          online: true,
          activePopHealthy: true,
          devices: !state.d1 ? [] : [{
            deviceId: state.d1.deviceId,
            clientPubKeyHex: state.d1.pubKeyHex,
            instanceId,
            userId: 'u_r3',
            label: 'desk',
            revocationEpoch: 1,
            revokedAtMs: state.mode === 'global' || (state.mode === 'partial' && instanceId === idA) ? 123 : null,
          }],
        }));
        return { ok: true, user, quotaPolicy: {}, devices: [], instances };
      },
      async authorizeDevice() { counts.auth += 1; return { ok: true }; },
      async assignClientTicket() {
        counts.tickets += 1;
        return { primaryPop: { popId: 'p1', regionId: 'us', wsUrl: 'wss://pop.example.invalid' }, popTicketB64: 'AQID' };
      },
    };
    const manager = new RelayTunnelManager();
    const clientStates = new Map();
    const bridge = {
      manager,
      disposeAll: () => manager.disposeAll(),
      registerSession(cfg) {
        const c = manager.registerSession(cfg);
        const cs = { code: 0, connected: false, cfg };
        clientStates.set(c, cs);
        c.isConnected = () => cs.connected && !cs.code;
        c.isRevoked = () => cs.code === 4003;
        c.isDisplaced = () => cs.code === 4009;
        c.connect = async () => { cs.connected = true; };
        return c;
      },
    };
    const create = () => createDesktopRelayAccountService({ getSecretStore: () => store, accountClient, relayBridge: bridge });
    const svc = create();
    assert.equal((await svc.login(creds)).ok, true);
    const readV2 = () => JSON.parse(db.get(v2Key));
    state.d1 = readV2();
    const kick = (code) => {
      const cs = clientStates.get(manager.getClient(idA));
      cs.code = code;
      cs.cfg[code === 4003 ? 'onRevoked' : 'onDisplaced']();
    };
    const reset = () => { counts.me = 0; counts.auth = 0; counts.tickets = 0; counts.writes = 0; };
    return { state, counts, db, store, accountClient, svc, manager, create, kick, readV2, reset };
  }

  // R2-1: Connected status-first revocation tears down A without WS close, emits 4003 pair with 0 transport calls, keeps B usable & preserves v2/pins
  {
    const f = await setupFixture();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    assert.equal((await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA })).ok, true);
    let openCalls = 0;
    f.manager.getClient(idA).openRpcSocket = () => { openCalls += 1; return { readyState: 0, close() {}, send() {} }; };
    f.state.mode = 'partial';
    await f.svc.getStatus();
    assert.equal(f.manager.getClient(idA), undefined);
    assert.equal(f.manager.getClient(idB)?.isConnected(), true);
    assert.equal(f.readV2().deviceId, f.state.d1.deviceId);
    assert.ok(f.db.has('relay:pinned-gw-keys:v1'));
    const events = [];
    f.svc.openRpcSocket(wsA, (e) => events.push(e));
    await tick();
    assert.equal(openCalls, 0);
    assert.deepEqual(events.map((e) => e.kind), ['error', 'close']);
    assert.equal(events[1].code, 4003);
    assert.equal((await f.svc.ensureConnected('https://inst_b.relay.hermes.internal/api/status')).ok, true);
  }

  // R2-2: Held authorizeDevice across partial-revocation getStatus -> 0 tickets & DEVICE_REVOKED; held assignClientTicket across passive 401 -> no client installed
  {
    const f = await setupFixture();
    f.reset();
    const wait = Promise.withResolvers();
    const started = Promise.withResolvers();
    const origAuth = f.accountClient.authorizeDevice.bind(f.accountClient);
    f.accountClient.authorizeDevice = async (req) => { const r = await origAuth(req); started.resolve(); await wait.promise; return r; };
    const pending = f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA });
    await started.promise;
    f.state.mode = 'partial';
    await f.svc.getStatus();
    wait.resolve();
    const res = await pending;
    assert.equal(res.ok, false);
    assert.equal(res.code, 'DEVICE_REVOKED');
    assert.equal(f.counts.tickets, 0);
  }
  {
    const f = await setupFixture();
    const wait = Promise.withResolvers();
    const started = Promise.withResolvers();
    const origAssign = f.accountClient.assignClientTicket.bind(f.accountClient);
    f.accountClient.assignClientTicket = async (req) => { const r = await origAssign(req); started.resolve(); await wait.promise; return r; };
    const pending = f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA });
    await started.promise;
    f.state.meError = 401;
    assert.equal((await f.svc.getStatus()).loggedIn, false);
    wait.resolve();
    const res = await pending;
    assert.equal(res.ok, false);
    assert.equal(f.manager.getClient(idA), undefined);
    assert.equal((await f.svc.ensureConnected(urlA)).ok, false);
  }

  // R2-3: Partial-revocation fresh login + v1-only migration (status-first & direct connect) record A's revocation while B connects; global revoke rotates D1->D2 cleanly
  {
    const f = await setupFixture();
    f.state.mode = 'partial';
    await f.svc.getStatus();
    assert.equal((await f.svc.login(creds)).ok, true);
    assert.equal(f.readV2().deviceId, f.state.d1.deviceId);
    f.reset();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).code, 'DEVICE_REVOKED');
    assert.deepEqual(f.counts, { me: 0, auth: 0, tickets: 0, writes: 0 });
    assert.equal((await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA })).ok, true);
  }
  for (const entry of ['getStatus', 'connectInstance']) {
    const f = await setupFixture();
    f.state.mode = 'partial';
    await f.store.setSecret('relay:client-identity:v1', JSON.stringify(f.state.d1));
    await f.store.deleteSecret(v2Key);
    f.reset();
    const cold = f.create();
    if (entry === 'getStatus') await cold.getStatus();
    const resA = await cold.connectInstance(entry === 'getStatus' ? { instanceId: idA, gwPubKeyHex: gwA } : { instanceId: idA });
    assert.equal(resA.code, 'DEVICE_REVOKED');
    assert.equal(f.counts.auth, 0);
    assert.equal(f.counts.tickets, 0);
    assert.equal(f.counts.writes, 1);
    assert.equal((await cold.connectInstance({ instanceId: idB, gwPubKeyHex: gwA })).ok, true);
  }

  // R2-4: Automatic settings sync discovering B does NOT reclaim displaced A; explicit manual reconnect reclaims A
  {
    const f = await setupFixture();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    f.kick(4009);
    f.reset();
    const state = createInitialState({ platform: 'win32' });
    let configs = [{ id: `relay_${idA}`, name: 'A', url: urlA, enabled: true, routeKind: 'relay', routePolicy: 'relay-only', relay: { instanceId: idA, gwPubKey: gwA, keyEpoch: 1 } }];
    const api = {
      relayConnectInstance: (req) => f.svc.connectInstance(req),
      authenticateGateway: async () => ({ ok: true, ticket: 'tk', latency: 1 }),
      relayGetAccountStatus: () => f.svc.getStatus(),
    };
    const socketFactory = () => {
      const sock = {
        readyState: 0,
        send(raw) { const { id } = JSON.parse(raw); if (id != null) queueMicrotask(() => sock.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id, result: { ok: true } }) })); },
        close() { sock.readyState = 3; sock.onclose?.({ code: 1000, reason: 'closed' }); },
      };
      queueMicrotask(() => { sock.readyState = 1; sock.onopen?.(); });
      return sock;
    };
    const deps = { getDesktopApi: () => api, getState: () => state, getFallbackPassword: () => 'pw', render() {}, socketFactory, onSecondarySlotConnected() {} };
    const w = createDesktopMultiGatewayWiring(deps);
    try {
      await w.syncConfiguredGateways({ configs, connectIds: [] });
      const ctrl = createSettingsRelayController({
        ...deps,
        getGatewayConfigs: () => configs,
        saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
        syncConfiguredGateways: (opts) => w.syncConfiguredGateways(opts),
        bootLog: { warn() {} },
        showToast() {},
        t: (k) => k,
      });
      await ctrl.ensureLoaded(true);
      await tick();
      assert.equal((await f.svc.ensureConnected(urlA)).ok, false);
      assert.equal(w.runtime.getSlot(`relay_${idB}`)?.connected, true);
      // Explicit manual reconnect reclaims A cleanly
      assert.equal(await w.runtime.reconnectGateway(`relay_${idA}`), true);
      assert.equal((await f.svc.ensureConnected(urlA)).ok, true);
    } finally {
      w.runtime.dispose();
    }
  }
});
