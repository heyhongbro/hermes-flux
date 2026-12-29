import assert from 'node:assert/strict';
import test from 'node:test';
import { RelayAccountError, RelayTunnelManager } from '@hermes-flux/core';
import { createMobileRelayAccountService } from '../../dist/capacitor-bridge.mjs';

const idA = 'inst_a';
const idB = 'inst_b';
const gwA = '44'.repeat(32);
const v1Key = 'relay:client-identity:v1';
const v2Key = 'relay:client-identity:v2:u';
const creds = { email: 'fixture@example.invalid', password: 'fixture' };
const tick = () => new Promise((r) => setImmediate(r));

function hold(obj, key, match = () => true, failStatus = 0) {
  const wait = Promise.withResolvers();
  const started = Promise.withResolvers();
  const orig = obj[key].bind(obj);
  obj[key] = async (...args) => {
    if (!match(...args)) return orig(...args);
    obj[key] = orig;
    const res = await orig(...args);
    started.resolve();
    await wait.promise;
    if (failStatus) throw new RelayAccountError(`err_${failStatus}`, failStatus, failStatus === 401 ? 'UNAUTHORIZED' : 'ERR');
    return res;
  };
  return { release: wait.resolve, ready: started.promise };
}

async function setupMobileR6() {
  const db = new Map();
  const counts = { me: 0, auth: 0, tickets: 0, writes: 0 };
  const state = { mode: 'active', overrideDev: null, d1: null, authDevices: [], ticketDevices: [], ticketByInstance: new Map() };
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
      const curDev = state.overrideDev || state.d1;
      const instances = [idA, idB].map((instanceId) => ({
        instanceId,
        gwPubKeyHex: gwA,
        keyEpoch: 1,
        hasRelay: true,
        devices: !curDev
          ? []
          : [{
              deviceId: curDev.deviceId,
              clientPubKeyHex: curDev.pubKeyHex,
              instanceId,
              userId: 'u',
              label: 'test',
              revocationEpoch: 1,
              revokedAtMs: state.mode === 'global' || (state.mode === 'partial' && instanceId === idA) ? 123 : null,
            }],
      }));
      return { user, quotaPolicy: {}, devices: [], instances };
    },
    async authorizeDevice(inp) {
      counts.auth += 1;
      state.authDevices.push({ instanceId: inp.instanceId, deviceId: inp.deviceId });
      return { ok: true };
    },
    async assignClientTicket(inp) {
      counts.tickets += 1;
      state.ticketByInstance.set(inp.instanceId, inp.deviceId);
      state.ticketDevices.push({ instanceId: inp.instanceId, deviceId: inp.deviceId });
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
  const readV2 = () => (db.has(v2Key) ? JSON.parse(db.get(v2Key)) : null);
  state.d1 = readV2();
  const reset = () => {
    counts.me = 0; counts.auth = 0; counts.tickets = 0; counts.writes = 0;
    state.authDevices.length = 0; state.ticketDevices.length = 0; state.ticketByInstance.clear();
  };
  return { db, counts, state, store, accountClient, manager, bridge, create, svc, readV2, reset };
}

test('Mobile Round 6 invariants: winning identity return, atomic reauth lock replacement, stale unbind guard, deferred passive calls, and stale login/reauth', async () => {
  // R6 P1-1a: Concurrent connects with no stored identity perform 1 v2 write and use identical winning deviceId
  {
    const f = await setupMobileR6();
    await f.store.deleteSecret(v2Key);
    await f.store.deleteSecret(v1Key);
    const cold = f.create();
    f.reset();
    const [resA, resB] = await Promise.all([
      cold.connectInstance({ instanceId: idA }),
      cold.connectInstance({ instanceId: idB }),
    ]);
    assert.equal(resA.ok, true);
    assert.equal(resB.ok, true);
    assert.equal(f.counts.writes, 1);
    const stored = f.readV2();
    assert.equal(f.state.ticketByInstance.get(idA), stored.deviceId);
    assert.equal(f.state.ticketByInstance.get(idB), stored.deviceId);
  }

  // R6 P1-1b: Held cold v1 read while same-session getStatus persists D2 -> never sends auth/ticket for revoked D1
  {
    const f = await setupMobileR6();
    await f.store.setSecret(v1Key, JSON.stringify(f.state.d1));
    await f.store.deleteSecret(v2Key);
    const cold = f.create();
    const hV1 = hold(f.store, 'getSecret', (k) => k === v1Key);
    const pending = cold.connectInstance({ instanceId: idA });
    await hV1.ready;
    f.state.mode = 'global';
    await cold.getStatus();
    const d2 = f.readV2();
    assert.notEqual(d2.deviceId, f.state.d1.deviceId);
    f.reset();
    hV1.release();
    await pending;
    assert.equal(f.readV2().deviceId, d2.deviceId);
    assert.equal(f.state.authDevices.some((a) => a.deviceId === f.state.d1.deviceId), false);
    assert.equal(f.state.ticketDevices.some((t) => t.deviceId === f.state.d1.deviceId), false);
  }

  // R6 P1-2: Successful reauthorizeThisDevice replaces old locks atomically with D2 revocations
  {
    const f = await setupMobileR6();
    const origAuth = f.accountClient.authorizeDevice.bind(f.accountClient);
    f.accountClient.authorizeDevice = async (inp) => {
      f.state.overrideDev = { deviceId: inp.deviceId, pubKeyHex: inp.clientPubKeyHex };
      f.state.mode = 'partial';
      return origAuth(inp);
    };
    assert.equal((await f.svc.reauthorizeThisDevice()).ok, true);
    f.reset();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA, allowDisplacedReclaim: false })).code, 'DEVICE_REVOKED');
    assert.equal(f.counts.auth, 0);
    assert.equal(f.counts.tickets, 0);
    assert.equal((await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA, allowDisplacedReclaim: false })).ok, true);
  }

  // R6 P1-3: Earlier unbind completing after fresh login does not clear replacement session lock
  {
    const f = await setupMobileR6();
    const hUnbind = hold(f.accountClient, 'unbindInstance');
    const oldUnbind = f.svc.unbindInstance({ instanceId: idA });
    await hUnbind.ready;
    f.state.mode = 'partial';
    assert.equal((await f.svc.login(creds)).ok, true);
    f.reset();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA, allowDisplacedReclaim: false })).code, 'DEVICE_REVOKED');
    hUnbind.release();
    assert.equal((await oldUnbind).ok, false);
    f.reset();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA, allowDisplacedReclaim: false })).code, 'DEVICE_REVOKED');
    assert.equal(f.counts.auth, 0);
    assert.equal(f.counts.tickets, 0);
    assert.equal((await f.svc.getStatus()).loggedIn, true);
  }

  // R6 P2-1 & P2-3: Passive status/refresh/connect defer behind verifyOtp; superseded login/reauth returns ok:false with no signed-out status
  {
    const f = await setupMobileR6();
    f.state.mode = 'global';
    const hOtp = hold(f.accountClient, 'getMe');
    const otpP = f.svc.verifyOtp({ ...creds, code: '111111' });
    await hOtp.ready;
    let refreshDone = false;
    const refreshP = f.svc.refreshInstances().then((r) => { refreshDone = true; return r; });
    await tick();
    assert.equal(refreshDone, false);
    hOtp.release();
    const [otpRes, refreshRes] = await Promise.all([otpP, refreshP]);
    assert.equal(otpRes.ok, true);
    assert.equal(refreshRes.ok, true);
    assert.equal(refreshRes.status?.deviceId, f.readV2().deviceId);
  }
  {
    const f = await setupMobileR6();
    const hOldLogin = hold(f.accountClient, 'getMe');
    const oldLogin = f.svc.login(creds);
    await hOldLogin.ready;
    assert.equal((await f.svc.login(creds)).ok, true);
    hOldLogin.release();
    const staleRes = await oldLogin;
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.status, undefined);
    assert.equal((await f.svc.getStatus()).loggedIn, true);
  }
});

test('Mobile Round 7 invariants: entry authOpSeq guards login/logout, post-build lock replacement on reauth failure, and owned final-overview 401', async () => {
  const sessionKey = 'relay:account-session:v1';
  const cacheKey = 'relay:account-cache:v1';
  const creds1 = { email: 'u1@example.invalid', password: 'pw1' };
  const creds2 = { email: 'u2@example.invalid', password: 'pw2' };
  const inputA = { instanceId: idA, gwPubKeyHex: gwA };

  async function setupMobileR7() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0 };
    const st = { mode: 'active', malformed: false, failCache: false, failSecondMe401: false, meSeq: 0 };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === cacheKey && st.failCache) throw new Error('disk full'); db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
      async hasSecret(k) { return db.has(k); },
      async listSecretKeys() { return [...db.keys()]; },
    };
    const mkUser = (email) => ({ userId: email.startsWith('u2') ? 'u2' : 'u1', email, displayName: email.split('@')[0], policyId: 'default', disabled: false, createdAtMs: 1 });
    let tok = 0;
    const accountClient = {
      async login(inp) { tok += 1; const user = mkUser(inp.email); return { user, sessionToken: `${user.userId}_t_${tok}`, expiresAtMs: Date.now() + 60_000 }; },
      async verifyOtp(inp) { return this.login(inp); },
      async logout() { return { ok: true }; },
      async getMe(inp) {
        counts.me += 1;
        st.meSeq += 1;
        if (st.failSecondMe401 && st.meSeq === 2) throw new RelayAccountError('expired', 401, 'UNAUTHORIZED');
        const userId = inp.sessionToken.startsWith('u2_') ? 'u2' : 'u1';
        const user = mkUser(`${userId}@example.invalid`);
        const dev = db.has(`relay:client-identity:v2:${userId}`) ? JSON.parse(db.get(`relay:client-identity:v2:${userId}`)) : null;
        const instances = [idA, idB].map((instanceId) => ({
          instanceId, gwPubKeyHex: gwA, keyEpoch: 1, hasRelay: true,
          devices: !dev ? [] : [{ deviceId: dev.deviceId, clientPubKeyHex: dev.pubKeyHex, instanceId, userId, label: 'test', revocationEpoch: 1, revokedAtMs: st.mode === 'partial' && instanceId === idA ? 123 : null }],
        }));
        return { user, quotaPolicy: {}, devices: [], instances, ...(st.malformed ? { activeClientSessions: [null] } : {}) };
      },
      async authorizeDevice() { counts.auth += 1; return { ok: true }; },
      async assignClientTicket() { counts.tickets += 1; return { primaryPop: { popId: 'p1', regionId: 'us', wsUrl: 'wss://pop.example.invalid' }, popTicketB64: 'AQID' }; },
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
    assert.equal((await svc.login(creds1)).ok, true);
    const reset = () => { counts.me = 0; counts.auth = 0; counts.tickets = 0; st.meSeq = 0; };
    return { db, counts, st, accountClient, manager, svc, reset };
  }

  // R7 P1-1a/b/c
  {
    const f = await setupMobileR7();
    const hLogin = hold(f.accountClient, 'login', (inp) => inp.email === creds1.email);
    const oldLogin = f.svc.login(creds1);
    await hLogin.ready;
    assert.equal((await f.svc.login(creds2)).ok, true);
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    const clientU2 = f.manager.getClient(idA);
    hLogin.release();
    assert.equal((await oldLogin).ok, false);
    assert.equal(f.manager.getClient(idA), clientU2);
    assert.equal((await f.svc.getStatus()).user?.userId, 'u2');
  }
  {
    const f = await setupMobileR7();
    const hLogout = hold(f.accountClient, 'logout');
    const oldLogout = f.svc.logout();
    await hLogout.ready;
    assert.equal((await f.svc.login(creds2)).ok, true);
    hLogout.release();
    assert.equal((await oldLogout).ok, false);
    assert.equal(f.db.has(sessionKey), true);
    assert.equal((await f.svc.getStatus()).user?.userId, 'u2');
  }
  {
    const f = await setupMobileR7();
    const hLogin = hold(f.accountClient, 'login', (inp) => inp.email === creds1.email);
    const oldLogin = f.svc.login(creds1);
    await hLogin.ready;
    assert.equal((await f.svc.logout()).ok, true);
    hLogin.release();
    assert.equal((await oldLogin).ok, false);
    assert.equal(f.db.has(sessionKey), false);
    assert.equal((await f.svc.getStatus()).loggedIn, false);
  }

  // R7 P1-2
  for (const kind of ['malformed', 'cacheWrite']) {
    const f = await setupMobileR7();
    f.st.mode = 'partial';
    await f.svc.getStatus();
    f.reset();
    assert.equal((await f.svc.connectInstance({ ...inputA, allowDisplacedReclaim: false })).code, 'DEVICE_REVOKED');
    const origAuth = f.accountClient.authorizeDevice.bind(f.accountClient);
    f.accountClient.authorizeDevice = async (inp) => {
      f.st.mode = 'active';
      if (kind === 'malformed') f.st.malformed = true;
      else f.st.failCache = true;
      return origAuth(inp);
    };
    assert.equal((await f.svc.reauthorizeThisDevice()).ok, false);
    f.st.malformed = false;
    f.st.failCache = false;
    f.reset();
    assert.equal((await f.svc.connectInstance({ ...inputA, allowDisplacedReclaim: false })).code, 'DEVICE_REVOKED');
    assert.equal(f.counts.auth, 0);
    assert.equal(f.counts.tickets, 0);
  }

  // R7 P2-1
  {
    const f = await setupMobileR7();
    f.reset();
    f.st.failSecondMe401 = true;
    const res = await f.svc.reauthorizeThisDevice();
    assert.equal(res.ok, false);
    assert.equal(res.status?.loggedIn, false);
    assert.equal(f.db.has(sessionKey), false);
  }
});
