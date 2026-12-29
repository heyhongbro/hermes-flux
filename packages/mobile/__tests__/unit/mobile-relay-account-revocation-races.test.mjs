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

test('Mobile Gate 5 mutation guards: cache-write staleness, quota online devices, and stale/detached client callbacks', async () => {
  const cacheKey = 'relay:account-cache:v1';
  const urlA = 'https://inst_a.relay.hermes.internal';
  const inputA = { instanceId: idA, gwPubKeyHex: gwA };

  // Line 413: held account-cache write during refreshInstances across replacement login -> returns stale & does not lock new session
  {
    const f = await setupMobileR6();
    f.state.mode = 'partial';
    const hCache = hold(f.store, 'setSecret', (k) => k === cacheKey);
    const staleRefresh = f.svc.refreshInstances();
    await hCache.ready;
    f.state.mode = 'active';
    assert.equal((await f.svc.login(creds)).ok, true);
    hCache.release();
    const res = await staleRefresh;
    assert.equal(res.ok, false);
    assert.equal(res.status, undefined);
    f.reset();
    assert.equal((await f.svc.connectInstance({ ...inputA, allowDisplacedReclaim: false })).ok, true);
  }

  // Line 414: view.onlineRelayDeviceIds clears cached quota fallback only when overview supplies activeClientSessions
  {
    const f = await setupMobileR6();
    let activeSessions = undefined;
    const origGetMe = f.accountClient.getMe.bind(f.accountClient);
    f.accountClient.getMe = async () => {
      const me = await origGetMe();
      return activeSessions !== undefined ? { ...me, activeClientSessions: activeSessions } : me;
    };
    const origTicket = f.accountClient.assignClientTicket.bind(f.accountClient);
    f.accountClient.assignClientTicket = async () => {
      throw new RelayAccountError('quota', 403, 'QUOTA_MAX_CLIENTS', {
        limit: 2,
        activeSessions: [{ deviceId: 'dev-quota-1', label: 'Other', instanceId: idA, connectedAtMs: 1 }],
      });
    };
    const quotaFail = await f.svc.connectInstance(inputA);
    assert.equal(quotaFail.ok, false);
    f.accountClient.assignClientTicket = origTicket;

    // Without activeClientSessions in overview, cached quota fallback is preserved
    const st1 = await f.svc.getStatus();
    assert.deepEqual(st1.onlineRelayDeviceIds, ['dev-quota-1']);
    assert.equal(st1.maxRelayClients, 2);

    // With activeClientSessions in overview, cached quota fallback is cleared
    activeSessions = [{ deviceId: 'dev-live-1', label: 'Live', instanceId: idA, connectedAtMs: 2 }];
    const st2 = await f.svc.getStatus();
    assert.deepEqual(st2.onlineRelayDeviceIds, ['dev-live-1']);

    // Subsequent overview without activeClientSessions must NOT resurrect stale quota fallback
    activeSessions = undefined;
    const st3 = await f.svc.getStatus();
    assert.equal(st3.onlineRelayDeviceIds, undefined);
  }

  // Lines 1078, 1079, 1090: stale onDisplaced/onTunnelInvalidated ignored; live onDisplaced marks lock even if client.isDisplaced()=false
  {
    const f = await setupMobileR6();
    const callbacksByClient = new Map();
    const popCalls = [];
    let popSeq = 0;
    const origTicket = f.accountClient.assignClientTicket.bind(f.accountClient);
    f.accountClient.assignClientTicket = async (inp) => {
      popSeq += 1;
      popCalls.push(inp.excludePopIds ?? []);
      const res = await origTicket(inp);
      return { ...res, primaryPop: { ...res.primaryPop, popId: `pop_${popSeq}` } };
    };
    const origReg = f.bridge.registerSession.bind(f.bridge);
    f.bridge.registerSession = (cfg) => {
      const c = origReg(cfg);
      callbacksByClient.set(c, cfg);
      return c;
    };

    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    const c1 = f.manager.getClient(idA);
    assert.ok(c1);

    // Replace session & connect c2 -> stale c1 callbacks must be ignored
    assert.equal((await f.svc.login(creds)).ok, true);
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    const c2 = f.manager.getClient(idA);
    assert.ok(c2 && c2 !== c1);

    callbacksByClient.get(c1).onDisplaced();
    callbacksByClient.get(c1).onTunnelInvalidated();
    assert.equal(f.manager.getClient(idA), c2, 'stale onTunnelInvalidated must not dispose replacement c2');
    assert.equal((await f.svc.ensureConnected(urlA)).ok, true, 'stale onDisplaced must not lock replacement session');

    // Verify c2 activePopMeta survived stale onTunnelInvalidated (forceRefreshPop passes excludePopIds=['pop_2'])
    popCalls.length = 0;
    assert.equal((await f.svc.ensureConnected(urlA, { forceRefreshPop: true })).ok, true);
    assert.deepEqual(popCalls[0], ['pop_2']);

    // Live c3 onDisplaced MUST set instanceLock even though mock client.isDisplaced() returns false!
    const c3 = f.manager.getClient(idA);
    callbacksByClient.get(c3).onDisplaced();
    const blocked = await f.svc.ensureConnected(urlA);
    assert.equal(blocked.ok, false);
    assert.match(blocked.error ?? '', /displaced|another/i);
  }

  // Lines 1092 & 1197: onTunnelInvalidated and disconnectInstance clear tracked client so subsequent onRevoked is ignored
  for (const mode of ['invalidate', 'disconnect']) {
    const f = await setupMobileR6();
    const cbs = [];
    const customBridge = {
      manager: {
        getClient: () => undefined,
        disposeSession: () => true,
        disposeAll: () => {},
      },
      disposeAll: () => {},
      openRpcSocket: () => { throw new Error('unused'); },
      registerSession(cfg) {
        cbs.push(cfg);
        return {
          isConnected: () => true,
          isRevoked: () => false,
          isDisplaced: () => false,
          connect: async () => {},
        };
      },
    };
    const svc = createMobileRelayAccountService({
      secretStore: f.store,
      accountClient: f.accountClient,
      relayBridge: customBridge,
      platform: 'android',
      deviceLabel: 'test',
    });
    assert.equal((await svc.connectInstance(inputA)).ok, true);
    if (mode === 'invalidate') {
      cbs[0].onTunnelInvalidated();
    } else {
      svc.disconnectInstance(idA);
    }
    // Because clearClient ran, old client is no longer current and its delayed onRevoked must NOT lock idA
    cbs[0].onRevoked();
    f.reset();
    assert.equal((await svc.connectInstance({ ...inputA, allowDisplacedReclaim: false })).ok, true);
  }
});
