import assert from 'node:assert/strict';
import test from 'node:test';
import { RelayAccountError, RelayTunnelManager } from '@hermes-flux/core';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';

const idA = 'inst_a';
const idB = 'inst_b';
const urlA = 'https://inst_a.relay.hermes.internal';
const wsA = 'wss://inst_a.relay.hermes.internal/api/ws';
const gwA = '44'.repeat(32);
const v1Key = 'relay:client-identity:v1';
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
  const state = { mode: 'active', meError: 0, authError: 0, omitA: false, overrideDev: null, d1: null, ticketDeviceId: '', authDevices: [], ticketDevices: [], ticketByInstance: new Map() };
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
      const curDev = state.overrideDev || state.d1;
      const ids = state.omitA ? [idB] : [idA, idB];
      const instances = ids.map((instanceId) => ({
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
      if (state.authError) throw new RelayAccountError('auth_err', state.authError, 'ERR');
      return { ok: true };
    },
    async assignClientTicket(inp) {
      counts.tickets += 1;
      state.ticketDeviceId = inp.deviceId;
      state.ticketByInstance.set(inp.instanceId, inp.deviceId);
      state.ticketDevices.push({ instanceId: inp.instanceId, deviceId: inp.deviceId });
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
  const create = () => createDesktopRelayAccountService({ getSecretStore: () => store, accountClient, relayBridge: bridge });
  const svc = create();
  assert.equal((await svc.login(creds)).ok, true);
  const readV2 = () => JSON.parse(db.get(v2Key));
  state.d1 = readV2();
  const reset = () => {
    counts.me = 0; counts.auth = 0; counts.tickets = 0; counts.writes = 0;
    state.authDevices.length = 0; state.ticketDevices.length = 0; state.ticketByInstance.clear();
  };
  return { db, counts, state, store, accountClient, manager, bridge, create, svc, readV2, reset };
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

test('Desktop Round 5 invariants: auth transition barriers, guarded v1 migration, disposed handshake rejection, and stale Settings refresh', async () => {
  // P1-1a: Old getStatus 401 during delayed saveAccountSession does not delete new session
  {
    const f = await setupDesktopFixture();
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

  // P1-1b: Concurrent getStatus / cold connect during held verifyOtp defer behind transition, observe D2 (never D1), and partial revocation retains A lock
  for (const bg of ['getStatus', 'coldConnect']) {
    const f = await setupDesktopFixture();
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
    const next = await f.svc.connectInstance(inputA);
    assert.equal(next.ok, true);
    assert.equal(f.state.ticketDeviceId, d2.deviceId);
    assert.equal(f.counts.tickets, bg === 'getStatus' ? 1 : 0);
  }
  {
    const f = await setupDesktopFixture();
    f.state.mode = 'partial';
    const hOtpMe = hold(f.accountClient, 'getMe');
    const otpPromise = f.svc.verifyOtp({ ...creds, code: '222222' });
    await hOtpMe.ready;
    const bgStatus = f.svc.getStatus();
    await tick();
    hOtpMe.release();
    assert.equal((await otpPromise).ok, true);
    await bgStatus;
    assert.equal(f.readV2().deviceId, f.state.d1.deviceId);
    f.reset();
    assert.equal((await f.svc.connectInstance(inputA)).code, 'DEVICE_REVOKED');
    assert.equal((await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA })).ok, true);
  }

  // P1-1c: Passive connect during held reauthorizeThisDevice defers and installs D2 (never D1); superseded reauth does not block newer login
  {
    const f = await setupDesktopFixture();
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
    assert.equal(f.state.ticketDevices.some((t) => t.deviceId === f.state.d1.deviceId), false);
  }
  {
    const f = await setupDesktopFixture();
    const hReauthMe = hold(f.accountClient, 'getMe', undefined, true);
    const staleReauth = f.svc.reauthorizeThisDevice();
    await hReauthMe.ready;
    assert.equal((await f.svc.login(creds)).ok, true);
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    hReauthMe.release();
    await staleReauth;
    assert.equal((await f.svc.getStatus()).loggedIn, true);
  }

  // P1-2: Canceled v1 migration does not overwrite replacement D2 (0 stale v2 writes)
  {
    const f = await setupDesktopFixture();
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
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'SESSION_INVALIDATED');
    assert.equal(f.counts.writes, 0);
    assert.equal(f.readV2().deviceId, d2.deviceId);
  }

  // P2-1: Disposed handshake rejection (4003 & 4009) during unbind leaves instance unlocked when A reappears active
  for (const [code, reason] of [[4003, 'DEVICE_REVOKED'], [4009, 'SESSION_DISPLACED']]) {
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

  // P2-2: Stale onRelayRefreshInstances (HTTP 200 and 401) across onRelayLogin keeps Settings signed_in; current-session 401 signs out
  for (const fail401 of [false, true]) {
    const f = await setupDesktopFixture();
    const appState = createInitialState({ platform: 'desktop' });
    let configs = [];
    const api = {
      relayGetAccountStatus: () => f.svc.getStatus(),
      relayRefreshInstances: () => f.svc.refreshInstances(),
      relayLogin: (inp) => f.svc.login(inp),
      relayConnectInstance: (inp) => f.svc.connectInstance(inp),
    };
    const ctrl = createSettingsRelayController({
      getDesktopApi: () => api,
      getState: () => appState,
      getGatewayConfigs: () => configs,
      saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
      syncConfiguredGateways: async () => {},
      render() {},
      bootLog: { warn() {} },
      showToast() {},
      t: (k) => k,
    });
    await ctrl.ensureLoaded(true);
    assert.equal(ctrl.getSnapshot().status, 'signed_in');
    const hRefresh = hold(f.accountClient, 'getMe', undefined, fail401);
    const staleRefresh = ctrl.actions.onRelayRefreshInstances();
    await hRefresh.ready;
    assert.equal((await ctrl.actions.onRelayLogin({ controlPlaneUrl: 'https://relay.hermes.internal', email: creds.email, password: creds.password })).ok, true);
    hRefresh.release();
    await staleRefresh;
    assert.equal(ctrl.getSnapshot().status, 'signed_in');
  }
  {
    const f = await setupDesktopFixture();
    const appState = createInitialState({ platform: 'desktop' });
    let configs = [];
    const api = {
      relayGetAccountStatus: () => f.svc.getStatus(),
      relayRefreshInstances: () => f.svc.refreshInstances(),
    };
    const ctrl = createSettingsRelayController({
      getDesktopApi: () => api,
      getState: () => appState,
      getGatewayConfigs: () => configs,
      saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
      syncConfiguredGateways: async () => {},
      render() {},
      bootLog: { warn() {} },
      showToast() {},
      t: (k) => k,
    });
    await ctrl.ensureLoaded(true);
    assert.equal(ctrl.getSnapshot().status, 'signed_in');
    f.state.meError = 401;
    await ctrl.actions.onRelayRefreshInstances();
    assert.equal(ctrl.getSnapshot().status, 'signed_out');
  }
});

test('Desktop Round 6 invariants: winning identity return, atomic reauth lock replacement, stale unbind guard, deferred passive calls, refresh render, and foreground auth generation', async () => {
  // R6 P1-1a: Concurrent connects with no stored identity perform 1 v2 write and use identical winning deviceId
  {
    const f = await setupDesktopFixture();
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
    const f = await setupDesktopFixture();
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

  // R6 P1-2: Successful reauthorizeThisDevice replaces old locks atomically with D2 revocations (A revoked, B active)
  {
    const f = await setupDesktopFixture();
    const origAuth = f.accountClient.authorizeDevice.bind(f.accountClient);
    f.accountClient.authorizeDevice = async (inp) => {
      f.state.overrideDev = { deviceId: inp.deviceId, pubKeyHex: inp.clientPubKeyHex };
      f.state.mode = 'partial';
      return origAuth(inp);
    };
    assert.equal((await f.svc.reauthorizeThisDevice()).ok, true);
    f.reset();
    const resA = await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA, allowDisplacedReclaim: false });
    assert.equal(resA.code, 'DEVICE_REVOKED');
    assert.equal(f.counts.auth, 0);
    assert.equal(f.counts.tickets, 0);
    assert.equal((await f.svc.connectInstance({ instanceId: idB, gwPubKeyHex: gwA, allowDisplacedReclaim: false })).ok, true);
  }

  // R6 P1-3: Earlier unbind completing after fresh login does not clear replacement session lock
  {
    const f = await setupDesktopFixture();
    const hUnbind = hold(f.accountClient, 'unbindInstance');
    const oldUnbind = f.svc.unbindInstance({ instanceId: idA });
    await hUnbind.ready;
    f.state.mode = 'partial';
    assert.equal((await f.svc.login(creds)).ok, true);
    f.reset();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA, allowDisplacedReclaim: false })).code, 'DEVICE_REVOKED');
    hUnbind.release();
    const unbindRes = await oldUnbind;
    assert.equal(unbindRes.ok, false);
    f.reset();
    assert.equal((await f.svc.connectInstance({ instanceId: idA, gwPubKeyHex: gwA, allowDisplacedReclaim: false })).code, 'DEVICE_REVOKED');
    assert.equal(f.counts.auth, 0);
    assert.equal(f.counts.tickets, 0);
    assert.equal((await f.svc.getStatus()).loggedIn, true);
  }

  // R6 P2-1: Settings ensureLoaded(true) during failing 503 reauth defers and stays signed_in
  {
    const f = await setupDesktopFixture();
    const appState = createInitialState({ platform: 'desktop' });
    let configs = [];
    const api = {
      relayGetAccountStatus: () => f.svc.getStatus(),
      relayReauthorizeDevice: () => f.svc.reauthorizeThisDevice(),
    };
    const ctrl = createSettingsRelayController({
      getDesktopApi: () => api,
      getState: () => appState,
      getGatewayConfigs: () => configs,
      saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
      syncConfiguredGateways: async () => {},
      render() {},
      bootLog: { warn() {} },
      showToast() {},
      t: (k) => k,
    });
    await ctrl.ensureLoaded(true);
    f.state.authError = 503;
    const hReauth = hold(f.accountClient, 'getMe');
    const reauthP = ctrl.actions.onRelayReauthorizeDevice();
    await hReauth.ready;
    const loadP = ctrl.ensureLoaded(true);
    await tick();
    hReauth.release();
    await Promise.all([reauthP, loadP]);
    assert.equal(ctrl.getSnapshot().status, 'signed_in');
  }

  // R6 P2-2: Current onRelayRefreshInstances renders busy=false for 200, 401, and sync failure
  for (const scenario of ['ok200', 'unauth401', 'syncFail']) {
    const f = await setupDesktopFixture();
    const appState = createInitialState({ platform: 'desktop' });
    let configs = [];
    const rendered = [];
    const api = {
      relayGetAccountStatus: () => f.svc.getStatus(),
      relayRefreshInstances: () => f.svc.refreshInstances(),
    };
    let ctrl;
    ctrl = createSettingsRelayController({
      getDesktopApi: () => api,
      getState: () => appState,
      getGatewayConfigs: () => configs,
      saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
      syncConfiguredGateways: async () => { if (scenario === 'syncFail') throw new Error('sync boom'); },
      render() { rendered.push({ status: ctrl.getSnapshot().status, busy: ctrl.getSnapshot().busy }); },
      bootLog: { warn() {} },
      showToast() {},
      t: (k) => k,
    });
    await ctrl.ensureLoaded(true);
    rendered.length = 0;
    if (scenario === 'unauth401') f.state.meError = 401;
    await ctrl.actions.onRelayRefreshInstances();
    const last = rendered.at(-1);
    assert.equal(last?.busy, false);
    assert.equal(last?.status, scenario === 'unauth401' ? 'signed_out' : 'signed_in');
  }

  // R6 P2-3: Held older login (200) and held older reauth (401) released after newer Settings login keep Settings signed_in
  for (const staleKind of ['login200', 'reauth401']) {
    const f = await setupDesktopFixture();
    const appState = createInitialState({ platform: 'desktop' });
    let configs = [];
    const api = {
      relayGetAccountStatus: () => f.svc.getStatus(),
      relayLogin: (inp) => f.svc.login(inp),
      relayReauthorizeDevice: () => f.svc.reauthorizeThisDevice(),
    };
    const ctrl = createSettingsRelayController({
      getDesktopApi: () => api,
      getState: () => appState,
      getGatewayConfigs: () => configs,
      saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
      syncConfiguredGateways: async () => {},
      render() {},
      bootLog: { warn() {} },
      showToast() {},
      t: (k) => k,
    });
    await ctrl.ensureLoaded(true);
    const hOld = hold(f.accountClient, 'getMe', undefined, staleKind === 'reauth401');
    const oldAction = staleKind === 'reauth401'
      ? ctrl.actions.onRelayReauthorizeDevice()
      : ctrl.actions.onRelayLogin({ controlPlaneUrl: 'https://relay.hermes.internal', email: creds.email, password: creds.password });
    await hOld.ready;
    assert.equal((await ctrl.actions.onRelayLogin({ controlPlaneUrl: 'https://relay.hermes.internal', email: creds.email, password: creds.password })).ok, true);
    hOld.release();
    await oldAction;
    assert.equal(ctrl.getSnapshot().status, 'signed_in');
    assert.equal((await f.svc.getStatus()).loggedIn, true);
  }
});

test('Desktop Round 7 invariants: entry authOpSeq guards login/logout, post-build lock replacement on reauth failure, and owned final-overview 401', async () => {
  const cacheKey = 'relay:account-cache:v1';
  const creds1 = { email: 'u1@example.invalid', password: 'pw1' };
  const creds2 = { email: 'u2@example.invalid', password: 'pw2' };

  async function setupR7() {
    const db = new Map();
    const counts = { me: 0, auth: 0, tickets: 0 };
    const st = { mode: 'active', malformed: false, failCache: false, failSecondMe401: false, meSeq: 0 };
    const store = {
      async getSecret(k) { return db.get(k) ?? null; },
      async setSecret(k, v) { if (k === cacheKey && st.failCache) throw new Error('disk full'); db.set(k, v); return true; },
      async deleteSecret(k) { return db.delete(k); },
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
    const svc = createDesktopRelayAccountService({ getSecretStore: () => store, accountClient, relayBridge: bridge });
    assert.equal((await svc.login(creds1)).ok, true);
    const reset = () => { counts.me = 0; counts.auth = 0; counts.tickets = 0; st.meSeq = 0; };
    return { db, counts, st, accountClient, manager, svc, reset };
  }

  // R7 P1-1a/b/c: Entry authOpSeq protects newer login & client from held older login/logout, and keeps logout signed out
  {
    const f = await setupR7();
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
    const f = await setupR7();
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
    const f = await setupR7();
    const hLogin = hold(f.accountClient, 'login', (inp) => inp.email === creds1.email);
    const oldLogin = f.svc.login(creds1);
    await hLogin.ready;
    assert.equal((await f.svc.logout()).ok, true);
    hLogin.release();
    assert.equal((await oldLogin).ok, false);
    assert.equal(f.db.has(sessionKey), false);
    assert.equal((await f.svc.getStatus()).loggedIn, false);
  }

  // R7 P1-2: Failed final status build (malformed activeClientSessions & rejected cache write) preserves prior DEVICE_REVOKED lock
  for (const kind of ['malformed', 'cacheWrite']) {
    const f = await setupR7();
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

  // R7 P2-1: Current 401 on second reauthorizeThisDevice getMe() signs Settings out with busy=false and no stored session
  {
    const f = await setupR7();
    const appState = createInitialState({ platform: 'desktop' });
    let configs = [];
    const rendered = [];
    const api = {
      relayGetAccountStatus: () => f.svc.getStatus(),
      relayReauthorizeDevice: () => f.svc.reauthorizeThisDevice(),
    };
    let ctrl;
    ctrl = createSettingsRelayController({
      getDesktopApi: () => api,
      getState: () => appState,
      getGatewayConfigs: () => configs,
      saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
      syncConfiguredGateways: async () => {},
      render() { rendered.push({ status: ctrl.getSnapshot().status, busy: ctrl.getSnapshot().busy }); },
      bootLog: { warn() {} },
      showToast() {},
      t: (k) => k,
    });
    await ctrl.ensureLoaded(true);
    rendered.length = 0;
    f.reset();
    f.st.failSecondMe401 = true;
    assert.equal((await ctrl.actions.onRelayReauthorizeDevice()).ok, false);
    assert.equal(f.db.has(sessionKey), false);
    assert.equal(rendered.at(-1)?.status, 'signed_out');
    assert.equal(rendered.at(-1)?.busy, false);
  }
});

test('Desktop Gate 5 mutation guards: pruneAuthorizedKeysForInstance isolation and ensureConnected branches', async () => {
  // Line 284: revoking idA prunes ONLY idA from authorizedDeviceKeys, keeping idB cached
  {
    const f = await setupDesktopFixture();
    const inputB = { instanceId: idB, gwPubKeyHex: gwA };
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    assert.equal((await f.svc.connectInstance(inputB)).ok, true);
    assert.equal(f.counts.auth, 2);
    f.state.mode = 'partial';
    await f.svc.getStatus();
    // Disconnect idB client and reconnect idB -> idB must still skip authorizeDevice (cached key survived)
    f.manager.disposeSession(idB);
    f.reset();
    assert.equal((await f.svc.connectInstance(inputB)).ok, true);
    assert.equal(f.counts.auth, 0, 'idB authorized key must survive idA revocation pruning');
    assert.equal(f.counts.tickets, 1);
  }

  // Lines 1281, 1283, 1286: ensureConnected optional chaining, early lock short-circuit, connected shortcut & forceRefreshPop
  {
    const f = await setupDesktopFixture();
    let sessionReads = 0;
    const origGetSecret = f.store.getSecret.bind(f.store);
    f.store.getSecret = async (k) => {
      if (k === sessionKey) sessionReads += 1;
      return origGetSecret(k);
    };

    // 1. Connected shortcut: ensureConnected without forceRefreshPop returns ok:true with 0 session reads and 0 tickets
    assert.equal((await f.svc.connectInstance(inputA)).ok, true);
    f.reset();
    sessionReads = 0;
    const alreadyOk = await f.svc.ensureConnected(urlA);
    assert.equal(alreadyOk.ok, true);
    assert.equal(sessionReads, 0, 'connected ensureConnected must short-circuit before connectInstance');
    assert.equal(f.counts.tickets, 0);

    // 2. forceRefreshPop: true bypasses connected shortcut and requests a fresh ticket
    f.reset();
    sessionReads = 0;
    const forced = await f.svc.ensureConnected(urlA, { forceRefreshPop: true });
    assert.equal(forced.ok, true);
    assert.equal(f.counts.tickets, 1, 'forceRefreshPop must bypass connected shortcut');

    // 3. Locked guard short-circuit: after 4003 revocation, ensureConnected returns ok:false with 0 session reads
    f.state.mode = 'partial';
    await f.svc.getStatus();
    f.reset();
    sessionReads = 0;
    const blocked = await f.svc.ensureConnected(urlA);
    assert.equal(blocked.ok, false);
    assert.match(blocked.error ?? '', /revoked/i);
    assert.equal(sessionReads, 0, 'ensureConnected lock guard must short-circuit before connectInstance');
    assert.equal(f.counts.tickets, 0);
  }

  // Line 1281 optional chaining: bridge missing manager or manager missing getClient must not throw
  for (const sparseBridge of [
    { disposeAll() {}, registerSession: () => { throw new Error('unexpected'); } },
    { manager: { disposeSession() {} }, disposeAll() {}, registerSession: () => { throw new Error('unexpected'); } },
  ]) {
    const f = await setupDesktopFixture();
    await f.store.deleteSecret(sessionKey);
    const svc = createDesktopRelayAccountService({
      getSecretStore: () => f.store,
      accountClient: f.accountClient,
      relayBridge: sparseBridge,
    });
    const res = await svc.ensureConnected(urlA);
    assert.equal(res.ok, false);
  }
});
