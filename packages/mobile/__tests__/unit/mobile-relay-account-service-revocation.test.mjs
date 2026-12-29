import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRelaySyntheticOrigin,
  generateX25519KeyPairRaw,
  RelayAccountError,
} from '@hermes-flux/core';
import {
  createMobileRelayAccountService,
  createMobileRelayRuntime,
} from '../../dist/capacitor-bridge.mjs';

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
  await assert.rejects(
    () => svc.openRpcSocket(`wss://inst_m1.relay.hermes.internal/api/ws`, () => {}),
    /4003 DEVICE_REVOKED/,
  );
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
  await assert.rejects(
    () => svc.openRpcSocket(`wss://inst_m1.relay.hermes.internal/api/ws`, () => {}),
    /4009 SESSION_DISPLACED/,
  );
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
