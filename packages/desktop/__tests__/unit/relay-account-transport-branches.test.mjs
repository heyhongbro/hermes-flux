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
} from '@hermes-flux/core';
import { createNodeBinaryWsTransport } from '../../dist/main/nodeBinaryWsTransport.mjs';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';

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
  // Trigger onRevoked for inst_good -> closes remaining sockets for inst_good
  const sid3 = svc.openRpcSocket('relay://inst_good.relay.hermes.local', (ev) => events.push(ev));
  openSockets[2]._throwOnClose = true;
  registeredCallbacks?.onRevoked?.();
  registeredCallbacks?.onTunnelInvalidated?.();
  assert.ok(events.some((e) => e.kind === 'message' && e.data === '123'));
  assert.ok(events.some((e) => e.socketId === sid1 && e.kind === 'close'));
  assert.ok(sid2 > 0 && sid3 > 0);

  // forceRefreshPop passes excludePopIds after an active pop was recorded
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
