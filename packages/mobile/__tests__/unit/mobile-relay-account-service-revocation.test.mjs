import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRelaySyntheticOrigin,
  generateX25519KeyPairRaw,
  RelayAccountError,
  RelayTunnelManager,
} from '@hermes-flux/core';
import {
  createMobileRelayAccountService,
  createMobileRelayRuntime,
} from '../../dist/capacitor-bridge.mjs';
import { createMultiGatewayRuntime } from '../../../desktop/dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createDesktopRelaySocketFactory } from '../../../desktop/dist/renderer/gateway/relayRpcSocket.mjs';
import { createDesktopMultiGatewayWiring } from '../../../desktop/dist/renderer/gateway/multiGatewayCoordinator.mjs';
import { createInitialState } from '../../../desktop/dist/renderer/state/appState.mjs';
import { createSettingsRelayController } from '../../../desktop/dist/renderer/services/settingsRelayActions.mjs';

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function createMemorySecretStore() {
  const map = new Map();
  return {
    map,
    async getSecret(k) {
      return map.get(k) ?? null;
    },
    async setSecret(k, v) {
      map.set(k, v);
      return true;
    },
    async deleteSecret(k) {
      return map.delete(k);
    },
  };
}

function createMemoryFilesystem() {
  const files = new Map();
  return {
    files,
    async readFile({ path: p }) {
      if (!files.has(p)) throw new Error(`ENOENT: ${p}`);
      return { data: files.get(p) };
    },
    async writeFile({ path: p, data }) {
      files.set(p, String(data));
      return { uri: `file://${p}` };
    },
  };
}

test('MobileRelayAccountService locks 4003 DEVICE_REVOKED across ensureConnected/connectInstance/reconnectActiveInstances/openRpcSocket without rotating identity until explicit recovery', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const gwHex = bytesToHex(gwKp.publicKeyRaw);
  const store = createMemorySecretStore();
  let mode = 'active';
  let revokedD1 = '';
  let authFail500 = false;
  const authCalls = [];
  const assignCalls = [];
  const clients = new Map();

  const accountClient = {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_mob_rev',
        expiresAtMs: Date.now() + 60_000,
        user: { userId: 'u_mob_rev', email: 'm@test.com', displayName: 'M', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
      };
    },
    async verifyOtp() {
      return this.login();
    },
    async logout() {
      return { ok: true };
    },
    async getMe() {
      const stored = JSON.parse((await store.getSecret('relay:client-identity:v2:u_mob_rev')) || 'null');
      const devEntry = (instId, revokedAtMs) => ({
        deviceId: stored?.deviceId ?? 'missing',
        userId: 'u_mob_rev',
        instanceId: instId,
        clientPubKeyHex: stored?.pubKeyHex ?? '00'.repeat(32),
        label: 'Mobile',
        revokedAtMs,
        revocationEpoch: revokedAtMs ? 1 : 0,
      });
      const isD1 = stored?.deviceId === revokedD1;
      const inst1Devs = stored ? [devEntry('inst_m1', isD1 && (mode === 'global-revoked' || mode === 'inst1-revoked') ? 8888 : null)] : [];
      const inst2Devs = stored ? [devEntry('inst_m2', isD1 && mode === 'global-revoked' ? 8888 : null)] : [];
      return {
        ok: true,
        user: { userId: 'u_mob_rev', email: 'm@test.com', displayName: 'M', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: {},
        usage: { monthlyBytes: 0, limitBytes: 1000 },
        instances: [
          { instanceId: 'inst_m1', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: inst1Devs },
          { instanceId: 'inst_m2', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: inst2Devs },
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
      return { primaryPop: { popId: 'pop-m1', regionId: 'us', wsUrl: 'wss://pop-m1.example/ws' }, popTicketB64: 'AQID' };
    },
  };

  const makeBridge = () => ({
    manager: {
      getClient: (id) => clients.get(id.toLowerCase()),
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
    openRpcSocket: () => ({ readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }),
    isRelayUrl: () => true,
    async handleAppResume() {},
    disposeAll() { clients.clear(); },
  });

  const svc = createMobileRelayAccountService({
    relayBridge: makeBridge(),
    secretStore: store,
    accountClient,
    deviceLabel: 'Pixel (Android)',
    platform: 'android',
  });

  revokedD1 = (await svc.login({ email: 'm@test.com', password: 'pw' })).status.deviceId;
  assert.equal((await svc.connectInstance({ instanceId: 'inst_m1', gwPubKeyHex: gwHex })).ok, true);
  assert.equal(authCalls.length, 1);
  assert.equal(assignCalls.length, 1);

  // Trigger 4003 DEVICE_REVOKED
  mode = 'global-revoked';
  const c1 = clients.get('inst_m1');
  c1.revoked = true;
  c1.connected = false;
  c1.cfg.onRevoked();

  // All connect/reconnect/RPC entry points fail closed with zero new authorize/assign and zero identity rotation
  const connRes = await svc.connectInstance({ instanceId: 'inst_m1' });
  assert.equal(connRes.ok, false);
  assert.equal(connRes.code, 'DEVICE_REVOKED');
  assert.equal(connRes.status, 403);
  const forceRes = await svc.connectInstance({ instanceId: 'inst_m1', forceRefreshPop: true });
  assert.equal(forceRes.ok, false);
  assert.equal(forceRes.code, 'DEVICE_REVOKED');
  const ensureRes = await svc.ensureConnected(`${buildRelaySyntheticOrigin('inst_m1')}/api/model/options`);
  assert.equal(ensureRes.ok, false);
  assert.match(ensureRes.error || '', /DEVICE_REVOKED/);
  const rpc4003Events = [];
  const sid4003 = await svc.openRpcSocket(`wss://inst_m1.relay.hermes.internal/api/ws`, (ev) => rpc4003Events.push(ev));
  await new Promise((r) => setImmediate(r));
  assert.equal(typeof sid4003, 'number');
  assert.deepEqual(rpc4003Events.map((e) => e.kind), ['error', 'close']);
  assert.equal(rpc4003Events[1].code, 4003);
  assert.equal(rpc4003Events[1].reason, 'DEVICE_REVOKED');
  await svc.reconnectActiveInstances();
  assert.equal((await svc.getStatus()).deviceId, revokedD1);
  assert.equal(JSON.parse(await store.getSecret('relay:client-identity:v2:u_mob_rev')).deviceId, revokedD1);
  assert.equal(authCalls.length, 1);
  assert.equal(assignCalls.length, 1);

  // Failed reauthorizeThisDevice (500) keeps revocation lock intact
  authFail500 = true;
  assert.equal((await svc.reauthorizeThisDevice()).ok, false);
  assert.equal((await svc.connectInstance({ instanceId: 'inst_m1' })).code, 'DEVICE_REVOKED');
  authFail500 = false;

  // Explicit reauthorizeThisDevice unlocks and rotates D1 -> D2
  const reauth = await svc.reauthorizeThisDevice();
  assert.equal(reauth.ok, true);
  const d2 = reauth.status.deviceId;
  assert.notEqual(d2, revokedD1);
  assert.equal((await svc.connectInstance({ instanceId: 'inst_m1' })).ok, true);
  assert.equal(assignCalls.at(-1).deviceId, d2);

  // 4009 SESSION_DISPLACED locks ensureConnected / openRpcSocket / reconnectActiveInstances while explicit connectInstance (reclaim) succeeds
  const c1Live = clients.get('inst_m1');
  const authBefore4009 = authCalls.length;
  const assignBefore4009 = assignCalls.length;
  c1Live.displaced = true;
  c1Live.connected = false;
  c1Live.cfg.onDisplaced();
  const ensure4009 = await svc.ensureConnected(`${buildRelaySyntheticOrigin('inst_m1')}/api/status`);
  assert.equal(ensure4009.ok, false);
  assert.match(ensure4009.error || '', /4009 SESSION_DISPLACED/);
  const rpc4009Events = [];
  const sid4009 = await svc.openRpcSocket(`wss://inst_m1.relay.hermes.internal/api/ws`, (ev) => rpc4009Events.push(ev));
  await new Promise((r) => setImmediate(r));
  assert.equal(typeof sid4009, 'number');
  assert.deepEqual(rpc4009Events.map((e) => e.kind), ['error', 'close']);
  assert.equal(rpc4009Events[1].code, 4009);
  assert.equal(rpc4009Events[1].reason, 'SESSION_DISPLACED');
  await svc.reconnectActiveInstances();
  assert.equal(authCalls.length, authBefore4009);
  assert.equal(assignCalls.length, assignBefore4009);
  assert.equal((await svc.connectInstance({ instanceId: 'inst_m1' })).ok, true);
  assert.equal((await svc.ensureConnected(`${buildRelaySyntheticOrigin('inst_m1')}/api/status`)).ok, true);

  // Cold-start connectInstance without gwPubKeyHex when stored identity is revoked -> fails closed with zero rotation
  clients.clear();
  revokedD1 = d2;
  mode = 'global-revoked';
  const authBeforeCold = authCalls.length;
  const assignBeforeCold = assignCalls.length;
  const svcCold = createMobileRelayAccountService({
    relayBridge: makeBridge(),
    secretStore: store,
    accountClient,
    deviceLabel: 'Pixel (Android)',
    platform: 'android',
  });
  const coldRes = await svcCold.connectInstance({ instanceId: 'inst_m1' });
  assert.equal(coldRes.ok, false);
  assert.equal(coldRes.code, 'DEVICE_REVOKED');
  assert.equal(JSON.parse(await store.getSecret('relay:client-identity:v2:u_mob_rev')).deviceId, d2);
  assert.equal(authCalls.length, authBeforeCold);
  assert.equal(assignCalls.length, assignBeforeCold);

  // Per-instance revocation locks inst_m1 only while allowing inst_m2
  mode = 'inst1-revoked';
  const svcPartial = createMobileRelayAccountService({
    relayBridge: makeBridge(),
    secretStore: store,
    accountClient,
    deviceLabel: 'Pixel (Android)',
    platform: 'android',
  });
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_m1' })).code, 'DEVICE_REVOKED');
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_m2' })).ok, true);

  // Fresh login unlocks revoked instance and rotates identity cleanly
  mode = 'global-revoked';
  const c2 = clients.get('inst_m2');
  c2.revoked = true;
  c2.connected = false;
  c2.cfg.onRevoked();
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_m2' })).code, 'DEVICE_REVOKED');
  const fresh = await svcPartial.login({ email: 'm@test.com', password: 'pw' });
  assert.equal(fresh.ok, true);
  assert.notEqual(fresh.status.deviceId, d2);
  assert.equal((await svcPartial.connectInstance({ instanceId: 'inst_m2' })).ok, true);
});

test('createMobileRelayRuntime.ensureRelayConnected blocks post-4003 revoked and post-4009 displaced tunnels with zero reconnects', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const gwHex = bytesToHex(gwKp.publicKeyRaw);
  const fsApi = createMemoryFilesystem();
  const authCalls = [];
  const assignCalls = [];

  const rt = createMobileRelayRuntime({
    filesystemApi: fsApi,
    deviceLabel: 'Pixel (Android)',
    accountClient: {
      async login() {
        return {
          ok: true,
          sessionToken: 'tok_rt',
          expiresAtMs: Date.now() + 60_000,
          user: { userId: 'u_rt', email: 'rt@test.com', displayName: 'RT', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
        };
      },
      async getMe() {
        return {
          ok: true,
          user: { userId: 'u_rt', email: 'rt@test.com', displayName: 'RT', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 1000 },
          instances: [{ instanceId: 'inst_rt', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: [] }],
          devices: [],
        };
      },
      async authorizeDevice(input) {
        authCalls.push(input.deviceId);
        return { ok: true, device: { deviceId: input.deviceId } };
      },
      async assignClientTicket(input) {
        assignCalls.push(input.deviceId);
        return { primaryPop: { popId: 'pop-rt', regionId: 'us', wsUrl: 'wss://pop-rt.example/ws' }, popTicketB64: 'AQID' };
      },
    },
  });

  await rt.accountService.login({ email: 'rt@test.com', password: 'pw' });
  let revoked = false;
  let displaced = false;
  let connected = false;
  let regCfg = null;
  rt.mobileRelayBridge.manager.getClient = () => ({
    isConnected: () => connected && !revoked && !displaced,
    isRevoked: () => revoked,
    isDisplaced: () => displaced,
  });
  rt.mobileRelayBridge.registerSession = (cfg) => {
    regCfg = cfg;
    return {
      connect: async () => { connected = true; },
    };
  };

  assert.equal((await rt.accountService.connectInstance({ instanceId: 'inst_rt', gwPubKeyHex: gwHex })).ok, true);
  revoked = true;
  connected = false;
  regCfg.onRevoked();
  const res4003 = await rt.ensureRelayConnected(`${buildRelaySyntheticOrigin('inst_rt')}/api/model/options`);
  assert.equal(res4003.ok, false);
  assert.match(res4003.error || '', /4003 DEVICE_REVOKED/);
  assert.equal(authCalls.length, 1);
  assert.equal(assignCalls.length, 1);

  await rt.accountService.reauthorizeThisDevice();
  revoked = false;
  assert.equal((await rt.accountService.connectInstance({ instanceId: 'inst_rt' })).ok, true);
  displaced = true;
  connected = false;
  regCfg.onDisplaced();
  const authBefore4009 = authCalls.length;
  const assignBefore4009 = assignCalls.length;
  const res4009 = await rt.ensureRelayConnected(`${buildRelaySyntheticOrigin('inst_rt')}/api/model/options`);
  assert.equal(res4009.ok, false);
  assert.match(res4009.error || '', /4009 SESSION_DISPLACED/);
  assert.equal(authCalls.length, authBefore4009);
  assert.equal(assignCalls.length, assignBefore4009);
});

test('MobileRelayAccountService Round 2 regression: passive status non-rotation (P1-1), supplied-key & pin-refresh partial revocation (P1-2), wakeSlot online non-reclaim (P1-3), 401 stale client teardown (P1-4), and openRpcSocket parity (P2-1)', async () => {
  const gwA = '44'.repeat(32);
  const gwA2 = '55'.repeat(32);
  const idA = 'inst_a';
  const idB = 'inst_b';
  const urlA = 'https://inst_a.relay.hermes.internal';
  const wsA = 'wss://inst_a.relay.hermes.internal/api/ws';
  const v2Key = 'relay:client-identity:v2:u_m_r2';
  const creds = { email: 'mr2@example.invalid', password: 'pw' };

  async function setupFixture() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
    const state = { counts, mode: 'active', meError: 0, gwOverride: '', failTunnel: false, d1: null };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === v2Key) counts.writes += 1; db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
    };
    const user = { userId: 'u_m_r2', email: creds.email, displayName: 'MR2', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 };
    const accountClient = {
      async login() { return { ok: true, user, sessionToken: 'tok_mr2', expiresAtMs: Date.now() + 60_000 }; },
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
                userId: 'u_m_r2',
                label: 'mob',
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
      openRpcSocket: () => ({ readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }),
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
    const create = () => createMobileRelayAccountService({ secretStore: store, accountClient, relayBridge: bridge, platform: 'android', deviceLabel: 'Pixel' });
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
  // changed-pin higher-epoch A without prior status also observes revocation via pin-refresh getMe
  {
    const f = await setupFixture();
    f.state.mode = 'partial';
    await f.svc.getStatus();
    f.reset();
    const resA = await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA });
    assert.equal(resA.ok, false);
    assert.equal(resA.code, 'DEVICE_REVOKED');
    assert.deepEqual(f.counts, { me: 0, auth: 0, tickets: 0, writes: 0 });
    assert.equal((await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA })).ok, true);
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
      authenticateGateway: async (req) => ({ ok: true, ticket: 'tk', latency: req.url === urlA ? 180 : 1, installId: 'ins_mr2' }),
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
        installId: 'ins_mr2',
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

  // P1-4: 4003 -> passive 401 -> login -> connect succeeds; 4009 -> passive 401 -> verifyOtp -> ensureConnected succeeds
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

  // P2-1: Mobile openRpcSocket resolves numeric socketId and emits ordered ['error', 'close'] with 4003/4009 (both pre-locked & delayed-connect) and renderer receives 4003/4009 (not 1006)
  for (const [code, reason] of [[4003, 'DEVICE_REVOKED'], [4009, 'SESSION_DISPLACED']]) {
    const f = await setupFixture();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    f.kick(code);
    f.reset();
    const events = [];
    const sid = await f.svc.openRpcSocket(wsA, (e) => events.push(e));
    await new Promise((r) => setImmediate(r));
    assert.equal(typeof sid, 'number');
    assert.deepEqual(events.map((e) => e.kind), ['error', 'close']);
    assert.equal(events[1].code, code);
    assert.equal(events[1].reason, reason);
    assert.deepEqual(f.counts, { me: 0, auth: 0, tickets: 0, writes: 0 });

    let listener = null;
    const bridgeApi = {
      relayRpcOpen: async (u) => f.svc.openRpcSocket(u, (ev) => listener?.(ev)),
      relayRpcSend: async () => true,
      relayRpcClose: async () => {},
      onRelayRpcEvent: (fn) => { listener = fn; return () => { listener = null; }; },
    };
    const sock = createDesktopRelaySocketFactory(() => bridgeApi)(wsA);
    const closeEv = await new Promise((resolve) => { sock.onclose = resolve; });
    assert.equal(closeEv.code, code);
    assert.equal(closeEv.reason, reason);
    assert.deepEqual(f.counts, { me: 0, auth: 0, tickets: 0, writes: 0 });
  }
  {
    // Cold-start delayed-connect revocation discovery in Mobile openRpcSocket -> 4003 DEVICE_REVOKED (0 auth/tickets/writes)
    const f = await setupFixture();
    f.state.mode = 'global';
    const cold = f.create();
    f.reset();
    const events = [];
    const sid = await cold.openRpcSocket(wsA, (e) => events.push(e));
    await new Promise((r) => setImmediate(r));
    assert.equal(typeof sid, 'number');
    assert.deepEqual(events.map((e) => e.kind), ['error', 'close']);
    assert.equal(events[1].code, 4003);
    assert.equal(events[1].reason, 'DEVICE_REVOKED');
    assert.deepEqual(f.counts, { me: 1, auth: 0, tickets: 0, writes: 0 });
  }
});

test('Mobile Round 3 regression: in-flight revocation/401 cancellation (R2-2), partial-login & v1-migration locks (R2-3), settings sync 4009 non-reclaim (R2-4), and real handshake-time 4003/4009 close codes (R2-5)', async () => {
  const gwA = '44'.repeat(32);
  const idA = 'inst_a';
  const idB = 'inst_b';
  const urlA = 'https://inst_a.relay.hermes.internal';
  const wsA = 'wss://inst_a.relay.hermes.internal/api/ws';
  const v2Key = 'relay:client-identity:v2:u_m_r3';
  const creds = { email: 'mr3@example.invalid', password: 'pw' };
  const tick = () => new Promise((r) => setImmediate(r));

  async function setupFixture() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
    const state = { counts, mode: 'active', meError: 0, d1: null };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === v2Key) counts.writes += 1; db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
    };
    const user = { userId: 'u_m_r3', email: creds.email, displayName: 'MR3', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 };
    const accountClient = {
      async login() { return { ok: true, user, sessionToken: 'tok_mr3', expiresAtMs: Date.now() + 60_000 }; },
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
            userId: 'u_m_r3',
            label: 'mob',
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
      openRpcSocket: () => ({ readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} }),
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
    const create = () => createMobileRelayAccountService({ secretStore: store, accountClient, relayBridge: bridge, platform: 'android', deviceLabel: 'Pixel' });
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
    return { state, counts, db, store, accountClient, svc, manager, bridge, create, kick, readV2, reset };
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

  // R2-3: Partial-revocation fresh login & v1-only migration (status-first & direct no-key connect) lock A while B connects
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

  // R2-4: Automatic settings sync discovering B does NOT reclaim displaced A on Mobile; manual reclaim works
  {
    const f = await setupFixture();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA })).ok, true);
    f.kick(4009);
    f.reset();
    const state = createInitialState({ platform: 'android' });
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
      assert.equal(await w.runtime.reconnectGateway(`relay_${idA}`), true);
      assert.equal((await f.svc.ensureConnected(urlA)).ok, true);
    } finally {
      w.runtime.dispose();
    }
  }

  // R2-5: Real Core RelayTunnelClient closing with 4003 / 4009 during initial handshake after authHello yields numeric socketId + exact close code (not 1006)
  for (const [code, reason] of [[4003, 'DEVICE_REVOKED'], [4009, 'SESSION_DISPLACED']]) {
    const f = await setupFixture();
    let sendClose = null;
    let helloCount = 0;
    f.bridge.registerSession = (cfg) => f.manager.registerSession({
      ...cfg,
      transportFactory: () => ({
        onOpen(fn) { queueMicrotask(fn); return () => {}; },
        onError: () => () => {},
        onBinaryMessage: () => () => {},
        close() {},
        sendBinary() { helloCount += 1; queueMicrotask(() => sendClose?.(code, reason)); },
        onClose(fn) { sendClose = fn; return () => {}; },
      }),
    });
    let listener = null;
    let sid = null;
    const events = [];
    const api = {
      relayRpcOpen: async (u) => {
        sid = await f.svc.openRpcSocket(u, (e) => { events.push(e.kind); listener?.(e); });
        return sid;
      },
      relayRpcSend: async () => true,
      relayRpcClose: async () => {},
      onRelayRpcEvent: (fn) => { listener = fn; return () => { listener = null; }; },
    };
    const sock = createDesktopRelaySocketFactory(() => api)(wsA);
    const closeEv = await new Promise((resolve) => { sock.onclose = resolve; });
    assert.equal(helloCount, 1);
    assert.equal(typeof sid, 'number');
    assert.deepEqual(events, ['error', 'close']);
    assert.equal(closeEv.code, code);
    assert.equal(closeEv.reason, reason);
    assert.equal((await f.svc.ensureConnected(urlA)).ok, false);
  }
});

test('Mobile Round 4 invariants: stale 401, unbind, storage barriers, and rotation client retirement', async () => {
  const idA = 'inst_a';
  const idB = 'inst_b';
  const urlA = 'https://inst_a.relay.hermes.internal';
  const gwA = '44'.repeat(32);
  const v2Key = 'relay:client-identity:v2:u';
  const pinsKey = 'relay:pinned-gw-keys:v1';
  const sessionKey = 'relay:account-session:v1';
  const creds = { email: 'fixture@example.invalid', password: 'fixture' };
  const inputA = { instanceId: idA, gwPubKeyHex: gwA };

  function hold(obj, key, match = () => true, fail401 = false) {
    const wait = Promise.withResolvers();
    const started = Promise.withResolvers();
    const orig = obj[key].bind(obj);
    obj[key] = async (...args) => {
      if (!match(...args)) return orig(...args);
      obj[key] = orig;
      const res = await orig(...args);
      started.resolve();
      await wait.promise;
      if (fail401) throw new RelayAccountError('expired', 401, 'UNAUTHORIZED');
      return res;
    };
    return { release: wait.resolve, ready: started.promise };
  }

  async function setupMobileR4() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
    const state = { mode: 'active', meError: 0, d1: null, ticketDeviceId: '' };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === v2Key) counts.writes += 1; db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
      async hasSecret(k) { return db.has(k); },
      async listSecretKeys() { return [...db.keys()]; },
    };
    const user = { userId: 'u', email: creds.email, displayName: 'Test', policyId: 'default', disabled: false, createdAtMs: 1 };
    let seq = 0;
    const accountClient = {
      async login() { seq += 1; return { user, sessionToken: `tok_${seq}`, expiresAtMs: Date.now() + 60_000 }; },
      async verifyOtp() { return this.login(); },
      async logout() { return { ok: true }; },
      async unbindInstance() { return { ok: true }; },
      async disconnectUserSession() { return { ok: true, deviceId: 'd1', disconnectedCount: 1 }; },
      async updateGatewayAccess() { return { ok: true, limit: 2, admittedCount: 1, admittedInstanceIds: [idA], pausedInstanceIds: [], stoppedInstanceIds: [] }; },
      async getMe() {
        counts.me += 1;
        if (state.meError) throw new RelayAccountError('expired', state.meError, 'UNAUTHORIZED');
        const instances = [idA, idB].map((instanceId) => ({
          instanceId,
          gwPubKeyHex: gwA,
          keyEpoch: 1,
          hasRelay: true,
          devices: !state.d1
            ? []
            : [{
                deviceId: state.d1.deviceId,
                clientPubKeyHex: state.d1.pubKeyHex,
                instanceId,
                userId: 'u',
                label: 'test',
                revocationEpoch: 1,
                revokedAtMs: state.mode === 'global' || (state.mode === 'partial' && instanceId === idA) ? 123 : null,
              }],
        }));
        return { user, quotaPolicy: {}, devices: [], instances };
      },
      async authorizeDevice() { counts.auth += 1; return { ok: true }; },
      async assignClientTicket(inp) {
        counts.tickets += 1;
        state.ticketDeviceId = inp.deviceId;
        return { primaryPop: { popId: 'p1', regionId: 'us', wsUrl: 'wss://pop.example.invalid' }, popTicketB64: 'AQID' };
      },
    };
    const manager = new RelayTunnelManager();
    const bridge = {
      manager,
      disposeAll: () => manager.disposeAll(),
      openRpcSocket: (u) => manager.openRpcSocketForUrl(u),
      registerSession(cfg) {
        const c = manager.registerSession(cfg);
        let connected = false;
        c.isConnected = () => connected;
        c.isRevoked = () => false;
        c.isDisplaced = () => false;
        c.connect = async () => { connected = true; };
        return c;
      },
    };
    const svc = createMobileRelayAccountService({ secretStore: store, accountClient, relayBridge: bridge, platform: 'android', deviceLabel: 'test' });
    assert.equal((await svc.login(creds)).ok, true);
    const readV2 = () => JSON.parse(db.get(v2Key));
    state.d1 = readV2();
    const reset = () => { counts.me = 0; counts.auth = 0; counts.tickets = 0; counts.writes = 0; };
    return { db, counts, state, store, accountClient, manager, bridge, svc, readV2, reset };
  }

  // R3-1a: Late assignClientTicket 401 preserves replacement login and client
  {
    const f = await setupMobileR4();
    const h = hold(f.accountClient, 'assignClientTicket', undefined, true);
    const pending = f.svc.connectInstance(inputA);
    await h.ready;
    assert.equal((await f.svc.login(creds)).ok, true);
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    const replacement = f.manager.getClient(idA);
    assert.ok(replacement);
    h.release();
    const stale = await pending;
    assert.equal(stale.code, 'SESSION_INVALIDATED');
    assert.equal((await f.svc.getStatus()).loggedIn, true);
    assert.equal(f.manager.getClient(idA), replacement);
  }

  // R3-1b: Late getStatus 401 and late mutation 401 preserve replacement login
  {
    const f = await setupMobileR4();
    const hStatus = hold(f.accountClient, 'getMe', undefined, true);
    const pendingStatus = f.svc.getStatus();
    await hStatus.ready;
    const hDisc = hold(f.accountClient, 'disconnectUserSession', undefined, true);
    const pendingDisc = f.svc.disconnectSession({ deviceId: 'd1' });
    await hDisc.ready;
    const hAccess = hold(f.accountClient, 'updateGatewayAccess', undefined, true);
    const pendingAccess = f.svc.updateGatewayAccess({ admittedInstanceIds: [idA] });
    await hAccess.ready;
    assert.equal((await f.svc.login(creds)).ok, true);
    hStatus.release();
    hDisc.release();
    hAccess.release();
    await Promise.all([pendingStatus, pendingDisc, pendingAccess]);
    assert.equal((await f.svc.getStatus()).loggedIn, true);
  }

  // R3-3: unbindInstance during held ticket prevents late registration and pin commit
  {
    const f = await setupMobileR4();
    const h = hold(f.accountClient, 'assignClientTicket');
    const pending = f.svc.connectInstance(inputA);
    await h.ready;
    const origGetMe = f.accountClient.getMe.bind(f.accountClient);
    f.accountClient.getMe = async () => {
      const r = await origGetMe();
      r.instances = r.instances.filter((i) => i.instanceId !== idA);
      return r;
    };
    assert.equal((await f.svc.unbindInstance({ instanceId: idA })).ok, true);
    h.release();
    const res = await pending;
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INSTANCE_INVALIDATED');
    assert.equal(f.manager.getClient(idA), undefined);
    assert.equal(JSON.parse((await f.store.getSecret(pinsKey)) || '{}')[idA], undefined);
    assert.equal((await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA })).ok, true);
  }

  // R3-4: Storage barriers on relay:pinned-gw-keys:v1 and relay:account-session:v1
  for (const secret of [pinsKey, sessionKey]) {
    const f = await setupMobileR4();
    const h = hold(f.store, 'getSecret', (k) => k === secret);
    const pending = f.svc.connectInstance(inputA);
    await h.ready;
    if (secret === pinsKey) {
      f.state.mode = 'partial';
      await f.svc.getStatus();
      assert.equal((await f.svc.ensureConnected(urlA)).ok, false);
    } else {
      f.state.meError = 401;
      assert.equal((await f.svc.getStatus()).loggedIn, false);
      f.state.meError = 0;
    }
    f.reset();
    h.release();
    const res = await pending;
    assert.equal(res.ok, false);
    assert.equal(res.code, secret === pinsKey ? 'DEVICE_REVOKED' : 'SESSION_INVALIDATED');
    assert.equal(f.manager.getClient(idA), undefined);
    assert.deepEqual(f.counts, { me: 0, auth: 0, tickets: 0, writes: 0 });
  }

  // R3-2a: Old handshaking D1 client is retired on D2 login and delayed 4003 cannot lock D2
  {
    const f = await setupMobileR4();
    const restore = f.bridge.registerSession.bind(f.bridge);
    const started = Promise.withResolvers();
    let sendClose = null;
    f.bridge.registerSession = (cfg) =>
      f.manager.registerSession({
        ...cfg,
        transportFactory: () => ({
          onOpen(fn) { queueMicrotask(fn); return () => {}; },
          onError: () => () => {},
          onBinaryMessage: () => () => {},
          close() {},
          sendBinary() { started.resolve(); },
          onClose(fn) { sendClose = fn; return () => { sendClose = null; }; },
        }),
      });
    const pending = f.svc.connectInstance(inputA);
    await started.promise;
    f.bridge.registerSession = restore;
    f.state.mode = 'global';
    assert.equal((await f.svc.login(creds)).ok, true);
    assert.notEqual(f.readV2().deviceId, f.state.d1.deviceId);
    assert.equal(sendClose, null);
    const stale = await pending;
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'SESSION_INVALIDATED');
    f.reset();
    const fresh = await f.svc.connectInstance(inputA);
    assert.equal(fresh.ok, true);
    assert.equal(f.counts.auth, 1);
    assert.equal(f.counts.tickets, 1);
  }

  // R3-2b: Active D1 client is retired across verifyOtp rotation so D2 cannot reuse D1
  {
    const f = await setupMobileR4();
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    const oldClient = f.manager.getClient(idA);
    assert.equal(f.state.ticketDeviceId, f.state.d1.deviceId);
    f.state.mode = 'global';
    assert.equal((await f.svc.verifyOtp({ ...creds, code: '111111' })).ok, true);
    const d2 = f.readV2();
    assert.notEqual(d2.deviceId, f.state.d1.deviceId);
    f.reset();
    const res = await f.svc.connectInstance(inputA);
    assert.equal(res.ok, true);
    assert.notEqual(f.manager.getClient(idA), oldClient);
    assert.equal(f.state.ticketDeviceId, d2.deviceId);
    assert.equal(f.counts.auth, 1);
    assert.equal(f.counts.tickets, 1);
  }
});

test('Mobile Round 5 invariants: auth transition barriers, guarded v1 migration, disposed handshake rejection, and stale refresh', async () => {
  const idA = 'inst_a';
  const idB = 'inst_b';
  const gwA = '44'.repeat(32);
  const v1Key = 'relay:client-identity:v1';
  const v2Key = 'relay:client-identity:v2:u';
  const sessionKey = 'relay:account-session:v1';
  const creds = { email: 'fixture@example.invalid', password: 'fixture' };
  const inputA = { instanceId: idA, gwPubKeyHex: gwA };
  const tick = () => new Promise((r) => setImmediate(r));

  function hold(obj, key, match = () => true, fail401 = false) {
    const wait = Promise.withResolvers();
    const started = Promise.withResolvers();
    const orig = obj[key].bind(obj);
    obj[key] = async (...args) => {
      if (!match(...args)) return orig(...args);
      obj[key] = orig;
      const res = await orig(...args);
      started.resolve();
      await wait.promise;
      if (fail401) throw new RelayAccountError('expired', 401, 'UNAUTHORIZED');
      return res;
    };
    return { release: wait.resolve, ready: started.promise };
  }

  async function setupMobileR5() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
    const state = { mode: 'active', meError: 0, omitA: false, d1: null, ticketDeviceId: '' };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === v2Key) counts.writes += 1; db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
      async hasSecret(k) { return db.has(k); },
      async listSecretKeys() { return [...db.keys()]; },
    };
    const user = { userId: 'u', email: creds.email, displayName: 'Test', policyId: 'default', disabled: false, createdAtMs: 1 };
    let seq = 0;
    const accountClient = {
      async login() { seq += 1; return { user, sessionToken: `tok_${seq}`, expiresAtMs: Date.now() + 60_000 }; },
      async verifyOtp() { return this.login(); },
      async logout() { return { ok: true }; },
      async unbindInstance() { return { ok: true }; },
      async getMe() {
        counts.me += 1;
        if (state.meError) throw new RelayAccountError('expired', state.meError, 'UNAUTHORIZED');
        const ids = state.omitA ? [idB] : [idA, idB];
        const instances = ids.map((instanceId) => ({
          instanceId,
          gwPubKeyHex: gwA,
          keyEpoch: 1,
          hasRelay: true,
          devices: !state.d1
            ? []
            : [{
                deviceId: state.d1.deviceId,
                clientPubKeyHex: state.d1.pubKeyHex,
                instanceId,
                userId: 'u',
                label: 'test',
                revocationEpoch: 1,
                revokedAtMs: state.mode === 'global' || (state.mode === 'partial' && instanceId === idA) ? 123 : null,
              }],
        }));
        return { user, quotaPolicy: {}, devices: [], instances };
      },
      async authorizeDevice() { counts.auth += 1; return { ok: true }; },
      async assignClientTicket(inp) {
        counts.tickets += 1;
        state.ticketDeviceId = inp.deviceId;
        return { primaryPop: { popId: 'p1', regionId: 'us', wsUrl: 'wss://pop.example.invalid' }, popTicketB64: 'AQID' };
      },
    };
    const manager = new RelayTunnelManager();
    const bridge = {
      manager,
      disposeAll: () => manager.disposeAll(),
      openRpcSocket: (u) => manager.openRpcSocketForUrl(u),
      registerSession(cfg) {
        const c = manager.registerSession(cfg);
        let connected = false;
        c.isConnected = () => connected;
        c.isRevoked = () => false;
        c.isDisplaced = () => false;
        c.connect = async () => { connected = true; };
        return c;
      },
    };
    const create = () => createMobileRelayAccountService({ secretStore: store, accountClient, relayBridge: bridge, platform: 'android', deviceLabel: 'test' });
    const svc = create();
    assert.equal((await svc.login(creds)).ok, true);
    const readV2 = () => JSON.parse(db.get(v2Key));
    state.d1 = readV2();
    const reset = () => { counts.me = 0; counts.auth = 0; counts.tickets = 0; counts.writes = 0; };
    return { db, counts, state, store, accountClient, manager, bridge, create, svc, readV2, reset };
  }

  // P1-1a: Old getStatus 401 during delayed saveAccountSession does not wipe new session
  {
    const f = await setupMobileR5();
    const hStatus = hold(f.accountClient, 'getMe', undefined, true);
    const oldStatus = f.svc.getStatus();
    await hStatus.ready;
    const saveWait = Promise.withResolvers();
    const saveStarted = Promise.withResolvers();
    const origSet = f.store.setSecret.bind(f.store);
    f.store.setSecret = async (k, v) => {
      if (k !== sessionKey) return origSet(k, v);
      f.store.setSecret = origSet;
      await origSet(k, v);
      saveStarted.resolve();
      await saveWait.promise;
      return true;
    };
    const loginPromise = f.svc.login(creds);
    await saveStarted.promise;
    hStatus.release();
    await oldStatus;
    saveWait.resolve();
    const loginRes = await loginPromise;
    assert.equal(loginRes.ok, true);
    assert.equal(loginRes.status?.loggedIn, true);
    assert.equal(f.db.has(sessionKey), true);
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
  }

  // P1-1b & P1-1c: Overview barriers during verifyOtp and reauthorizeThisDevice defer passive callers and observe D2
  for (const bg of ['getStatus', 'coldConnect']) {
    const f = await setupMobileR5();
    f.state.mode = 'global';
    const hOtpMe = hold(f.accountClient, 'getMe');
    const otpPromise = f.svc.verifyOtp({ ...creds, code: '111111' });
    await hOtpMe.ready;
    let bgDone = false;
    const bgPromise = (bg === 'getStatus'
      ? f.svc.getStatus()
      : f.svc.connectInstance({ instanceId: idA, allowDisplacedReclaim: false })).then((r) => { bgDone = true; return r; });
    await tick();
    assert.equal(bgDone, false);
    hOtpMe.release();
    const [otpRes, bgRes] = await Promise.all([otpPromise, bgPromise]);
    assert.equal(otpRes.ok, true);
    const d2 = f.readV2();
    assert.notEqual(d2.deviceId, f.state.d1.deviceId);
    if (bg === 'getStatus') assert.equal(bgRes.deviceId, d2.deviceId);
    else { assert.equal(bgRes.ok, true); assert.equal(f.state.ticketDeviceId, d2.deviceId); }
    f.reset();
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    assert.equal(f.state.ticketDeviceId, d2.deviceId);
    assert.equal(f.counts.tickets, bg === 'getStatus' ? 1 : 0);
  }
  {
    const f = await setupMobileR5();
    const hReauthMe = hold(f.accountClient, 'getMe');
    const reauthPromise = f.svc.reauthorizeThisDevice();
    await hReauthMe.ready;
    let bgDone = false;
    const bgPromise = f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA, allowDisplacedReclaim: false }).then((r) => { bgDone = true; return r; });
    await tick();
    assert.equal(bgDone, false);
    hReauthMe.release();
    const [reauthRes, bgRes] = await Promise.all([reauthPromise, bgPromise]);
    assert.equal(reauthRes.ok, true);
    assert.equal(bgRes.ok, true);
    const d2 = f.readV2();
    assert.notEqual(d2.deviceId, f.state.d1.deviceId);
    assert.equal(f.state.ticketDeviceId, d2.deviceId);
  }

  // P1-2: Canceled v1 migration does not overwrite replacement D2
  {
    const f = await setupMobileR5();
    await f.store.setSecret(v1Key, JSON.stringify(f.state.d1));
    await f.store.deleteSecret(v2Key);
    const cold = f.create();
    const hV1 = hold(f.store, 'getSecret', (k) => k === v1Key);
    const pending = cold.connectInstance({ instanceId: idA });
    await hV1.ready;
    f.state.mode = 'global';
    assert.equal((await cold.login(creds)).ok, true);
    const d2 = f.readV2();
    assert.notEqual(d2.deviceId, f.state.d1.deviceId);
    f.reset();
    hV1.release();
    const stale = await pending;
    assert.equal(stale.code, 'SESSION_INVALIDATED');
    assert.equal(f.counts.writes, 0);
    assert.equal(f.readV2().deviceId, d2.deviceId);
  }

  // P2-1: Disposed handshake rejection (4003 & 4009) during unbind leaves instance unlocked
  for (const [code, reason] of [[4003, 'DEVICE_REVOKED'], [4009, 'SESSION_DISPLACED']]) {
    const f = await setupMobileR5();
    const restore = f.bridge.registerSession.bind(f.bridge);
    const started = Promise.withResolvers();
    let sendClose = null;
    f.bridge.registerSession = (cfg) =>
      f.manager.registerSession({
        ...cfg,
        transportFactory: () => ({
          onOpen(fn) { queueMicrotask(fn); return () => {}; },
          onError: () => () => {},
          onBinaryMessage: () => () => {},
          close() {},
          sendBinary() { started.resolve(); },
          onClose(fn) { sendClose = fn; return () => { sendClose = null; }; },
        }),
      });
    const hUnbind = hold(f.accountClient, 'unbindInstance');
    const unbindPromise = f.svc.unbindInstance({ instanceId: idA });
    await hUnbind.ready;
    const connPromise = f.svc.connectInstance(inputA);
    await started.promise;
    f.state.omitA = true;
    sendClose?.(code, reason);
    hUnbind.release();
    const [unbindRes] = await Promise.all([unbindPromise, connPromise]);
    assert.equal(unbindRes.ok, true);
    f.bridge.registerSession = restore;
    f.state.omitA = false;
    f.reset();
    const next = await f.svc.connectInstance({ instanceId: idA, allowDisplacedReclaim: false });
    assert.equal(next.ok, true);
    assert.equal(f.counts.auth, 1);
    assert.equal(f.counts.tickets, 1);
  }

  // P2-2: Stale refreshInstances (200 & 401) returns ok:false with no signed-out status; current-session 401 signs out
  for (const fail401 of [false, true]) {
    const f = await setupMobileR5();
    const hRefresh = hold(f.accountClient, 'getMe', undefined, fail401);
    const staleRefresh = f.svc.refreshInstances();
    await hRefresh.ready;
    assert.equal((await f.svc.login(creds)).ok, true);
    hRefresh.release();
    const res = await staleRefresh;
    assert.equal(res.ok, false);
    assert.equal(res.status, undefined);
    assert.equal((await f.svc.getStatus()).loggedIn, true);
  }
  {
    const f = await setupMobileR5();
    f.state.meError = 401;
    const res = await f.svc.refreshInstances();
    assert.equal(res.ok, true);
    assert.equal(res.status?.loggedIn, false);
    assert.equal(f.db.has(sessionKey), false);
  }
});
