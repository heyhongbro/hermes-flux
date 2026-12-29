import assert from 'node:assert/strict';
import test from 'node:test';
import { RelayAccountError, RelayTunnelManager } from '@hermes-flux/core';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';

const idA = 'inst_a';
const idB = 'inst_b';
const urlA = 'https://inst_a.relay.hermes.internal';
const wsA = 'wss://inst_a.relay.hermes.internal/api/ws';
const gwA = '44'.repeat(32);
const v2Key = 'relay:client-identity:v2:u';
const pinsKey = 'relay:pinned-gw-keys:v1';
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

async function setupDesktopFixture() {
  const db = new Map();
  const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
  const state = { mode: 'active', meError: 0, d1: null, ticketDeviceId: '' };
  const store = {
    async getSecret(k) { return db.get(k) ?? null; },
    async setSecret(k, v) { if (k === v2Key) counts.writes += 1; db.set(k, v); return true; },
    async deleteSecret(k) { return db.delete(k); },
  };
  const user = { userId: 'u', email: creds.email, displayName: 'Test', policyId: 'default', disabled: false, createdAtMs: 1 };
  let sessionSeq = 0;
  const accountClient = {
    async login() { sessionSeq += 1; return { user, sessionToken: `tok_${sessionSeq}`, expiresAtMs: Date.now() + 60_000 }; },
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
  const states = new Map();
  const bridge = {
    manager,
    disposeAll: () => manager.disposeAll(),
    registerSession(cfg) {
      const c = manager.registerSession(cfg);
      const cs = { code: 0, connected: false, cfg };
      states.set(c, cs);
      c.isConnected = () => cs.connected && !cs.code;
      c.isRevoked = () => cs.code === 4003;
      c.isDisplaced = () => cs.code === 4009;
      c.connect = async () => { cs.connected = true; };
      return c;
    },
  };
  const svc = createDesktopRelayAccountService({ getSecretStore: () => store, accountClient, relayBridge: bridge });
  assert.equal((await svc.login(creds)).ok, true);
  const readV2 = () => JSON.parse(db.get(v2Key));
  state.d1 = readV2();
  const reset = () => { counts.me = 0; counts.auth = 0; counts.tickets = 0; counts.writes = 0; };
  return { db, counts, state, store, accountClient, manager, bridge, svc, readV2, reset };
}

test('Desktop Round 4 invariants: stale 401, unbind, storage barriers, rotation client retirement, and unified cold RPC terminal pair', async () => {
  // R3-1a: Late assignClientTicket 401 does not log out replacement login or dispose replacement client
  {
    const f = await setupDesktopFixture();
    const h = hold(f.accountClient, 'assignClientTicket', undefined, true);
    const pending = f.svc.connectInstance(inputA);
    await h.ready;
    assert.equal((await f.svc.login(creds)).ok, true);
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    const replacement = f.manager.getClient(idA);
    assert.ok(replacement);
    h.release();
    const stale = await pending;
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'SESSION_INVALIDATED');
    assert.equal((await f.svc.getStatus()).loggedIn, true);
    assert.equal(f.manager.getClient(idA), replacement);
  }

  // R3-1b: Late getStatus 401 and late mutation 401 do not clear replacement login
  {
    const f = await setupDesktopFixture();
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

  // R3-3: unbindInstance during held assignClientTicket prevents late registration and pin commit while B still connects
  {
    const f = await setupDesktopFixture();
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

  // R3-4: Storage barriers on relay:pinned-gw-keys:v1 and relay:account-session:v1 recheck continuation before auth/tickets
  for (const secret of [pinsKey, sessionKey]) {
    const f = await setupDesktopFixture();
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
    const f = await setupDesktopFixture();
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
    const f = await setupDesktopFixture();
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

  // R3-5a: Cold Desktop openRpcSocket overview 4003 emits ['error', 'close'] with 4003 once
  {
    const f = await setupDesktopFixture();
    f.state.mode = 'global';
    f.reset();
    const events = [];
    const sid = f.svc.openRpcSocket(wsA, (e) => events.push(e));
    await tick();
    assert.equal(typeof sid, 'number');
    assert.deepEqual(events.map((e) => e.kind), ['error', 'close']);
    assert.equal(events[1].code, 4003);
    assert.equal(events[1].reason, 'DEVICE_REVOKED');
    assert.deepEqual(f.counts, { me: 1, auth: 0, tickets: 0, writes: 0 });
  }

  // R3-5b: Cold Desktop openRpcSocket handshake 4003/4009 emits ['error', 'close'] once; user early close emits ['close']
  for (const [code, reason] of [[4003, 'DEVICE_REVOKED'], [4009, 'SESSION_DISPLACED']]) {
    const f = await setupDesktopFixture();
    let sendClose = null;
    f.bridge.registerSession = (cfg) =>
      f.manager.registerSession({
        ...cfg,
        transportFactory: () => ({
          onOpen(fn) { queueMicrotask(fn); return () => {}; },
          onError: () => () => {},
          onBinaryMessage: () => () => {},
          close() {},
          sendBinary() { queueMicrotask(() => sendClose?.(code, reason)); },
          onClose(fn) { sendClose = fn; return () => { sendClose = null; }; },
        }),
      });
    const events = [];
    const sid = f.svc.openRpcSocket(wsA, (e) => events.push(e));
    await tick();
    await tick();
    assert.equal(typeof sid, 'number');
    assert.deepEqual(events.map((e) => e.kind), ['error', 'close']);
    assert.equal(events[1].code, code);
    assert.equal(events[1].reason, reason);
  }
  {
    const f = await setupDesktopFixture();
    const h = hold(f.accountClient, 'getMe');
    const events = [];
    const sid = f.svc.openRpcSocket(wsA, (e) => events.push(e));
    await h.ready;
    f.svc.closeRpcSocket(sid, 1000, 'user-cancel');
    h.release();
    await tick();
    assert.deepEqual(events.map((e) => e.kind), ['close']);
    assert.equal(events[0].code, 1000);
    assert.equal(events[0].reason, 'user-cancel');
  }
});
