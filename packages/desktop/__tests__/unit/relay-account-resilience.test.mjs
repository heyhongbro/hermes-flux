import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateMultiGatewaySnapshots,
  detectCloneCollisions,
  RelayAccountError,
  RPC_SOCKET_READY_STATE,
} from '@hermes-flux/core';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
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

test('DesktopRelayAccountService wires 4009/4003 close codes and passes excludePopIds on forceRefreshPop (Bug #5, #7)', async () => {
  const store = createMemorySecretStore();
  let registeredCfg = null;
  const ticketRequests = [];
  let connected = false;
  const fakeSock = {
    readyState: RPC_SOCKET_READY_STATE.OPEN,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    sent: [],
    closeCalls: [],
    send(d) {
      this.sent.push(d);
    },
    close(code, reason) {
      this.closeCalls.push({ code, reason });
      this.readyState = RPC_SOCKET_READY_STATE.CLOSED;
      this.onclose?.({ code, reason });
    },
  };

  const gwPubKeyHex = '22'.repeat(32);
  const svc = createDesktopRelayAccountService({
    getSecretStore: () => store,
    relayBridge: {
      manager: {
        getClient: () => ({ isConnected: () => connected }),
        disposeSession: () => {
          connected = false;
          return true;
        },
        openRpcSocketForUrl: () => fakeSock,
      },
      registerSession(cfg) {
        registeredCfg = cfg;
        return {
          connect: async () => {
            connected = true;
          },
        };
      },
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        sessionToken: 'sess_p0',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => ({
        ok: true,
        user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        instances: [{
          instanceId: 'inst_p0',
          hostname: 'box',
          gwPubKeyHex,
          keyEpoch: 1,
          activePopId: 'pop-1',
          standbyPopId: 'pop-2',
          activePopRegion: 'local',
          activePopHealthy: true,
          devices: [],
        }],
        devices: [],
      }),
      authorizeDevice: async () => ({ ok: true }),
      assignClientTicket: async (inp) => {
        ticketRequests.push(inp);
        const isRetry = Array.isArray(inp.excludePopIds) && inp.excludePopIds.includes('pop-1');
        return {
          ok: true,
          primaryPop: {
            popId: isRetry ? 'pop-2' : 'pop-1',
            regionId: 'local',
            wsUrl: isRetry ? 'wss://pop2.example/ws' : 'wss://pop1.example/ws',
          },
          popTicketB64: Buffer.from('tkt').toString('base64'),
        };
      },
    },
  });

  await svc.login({ email: 'u@test.com', password: 'pw' });
  const c1 = await svc.connectInstance({ instanceId: 'inst_p0' });
  assert.equal(c1.ok, true);
  assert.equal(c1.popId, 'pop-1');
  assert.equal(typeof registeredCfg.onDisplaced, 'function');
  assert.equal(typeof registeredCfg.onRevoked, 'function');

  // Force refresh passes previous pop-1 in excludePopIds
  const c2 = await svc.connectInstance({ instanceId: 'inst_p0', forceRefreshPop: true });
  assert.equal(c2.ok, true);
  assert.equal(c2.popId, 'pop-2');
  assert.deepEqual(ticketRequests[1].excludePopIds, ['pop-1']);

  // Open RPC socket & simulate 4009 displacement -> emits close with code 4009 & clears activePopMeta
  const evs = [];
  svc.openRpcSocket('wss://inst_p0.relay.hermes.internal/api/ws', (ev) => evs.push(ev));
  registeredCfg.onDisplaced();
  assert.deepEqual(fakeSock.closeCalls.at(-1), { code: 4009, reason: 'SESSION_DISPLACED' });
  const closeEv = evs.find((e) => e.kind === 'close');
  assert.equal(closeEv?.code, 4009);
  assert.equal(closeEv?.reason, 'SESSION_DISPLACED');
});

test('TC-SW-P1-02: Control Plane 503 outage preserves cached session & direct gateways without wiping configs', async () => {
  const store = createMemorySecretStore();
  let getMeCount = 0;
  const cachedInst = {
    instanceId: 'inst_cached_1',
    hostname: 'home-box',
    displayName: 'Home Box',
    gwPubKeyHex: '33'.repeat(32),
    keyEpoch: 1,
    activePopId: 'pop-1',
    standbyPopId: 'pop-2',
    activePopRegion: 'us-west',
    activePopHealthy: true,
    online: true,
    lastSeenMs: 1_700_000_000_000,
    devices: [],
  };

  const svc = createDesktopRelayAccountService({
    getSecretStore: () => store,
    relayBridge: {
      manager: {
        getClient: () => null,
        disposeSession: () => false,
        openRpcSocketForUrl: () => {
          throw new Error('unused');
        },
      },
      registerSession: () => {
        throw new Error('unused');
      },
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: { userId: 'u_outage', email: 'outage@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        sessionToken: 'sess_keep',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => {
        getMeCount += 1;
        if (getMeCount <= 2) {
          return {
            ok: true,
            user: { userId: 'u_outage', email: 'outage@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
            instances: [cachedInst],
            devices: [],
          };
        }
        throw new RelayAccountError('control plane 503 unavailable', 503);
      },
    },
  });

  await svc.login({ email: 'outage@test.com', password: 'pw' });
  const initialStatus = await svc.getStatus();
  assert.equal(initialStatus.loggedIn, true);
  assert.equal(initialStatus.instances.length, 1);

  // Subsequent 503 keeps session loggedIn=true with error flag
  const outageStatus = await svc.getStatus();
  assert.equal(outageStatus.loggedIn, true);
  assert.match(outageStatus.error || '', /503/);

  // SettingsRelayController must preserve cached relay + direct configs when view.error is set
  let savedConfigs = [
    {
      id: 'relay_inst_cached_1',
      name: 'Home Box',
      url: 'https://inst_cached_1.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_cached_1', gwPubKey: '33'.repeat(32) },
    },
    {
      id: 'custom_direct_1',
      name: 'Direct Lab',
      url: 'https://lab.example:9119',
      enabled: true,
      routeKind: 'custom-direct',
    },
  ];
  const disconnectedIds = [];
  const ctrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayGetAccountStatus: () => svc.getStatus(),
      relayDisconnectInstance: async (id) => {
        disconnectedIds.push(id);
        return true;
      },
    }),
    getGatewayConfigs: () => savedConfigs,
    saveGatewayConfigs: (next) => {
      savedConfigs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async () => {},
    connect: async () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  await ctrl.ensureLoaded(true);
  assert.equal(savedConfigs.length, 2, 'CP 503 outage must NOT wipe cached relay or direct gateways');
  assert.deepEqual(disconnectedIds, []);
});

test('TC-SW-P1-03: Clone conflict with same installId and distinct gwPubKey/fingerprint stays strictly isolated', () => {
  const sharedInstallId = 'vm-clone-install-99';
  const cloneSlices = [
    {
      gatewayId: 'gw-orig',
      name: 'Prod Box A',
      shortAlias: 'A',
      installId: sharedInstallId,
      fingerprint: 'fp_aaaa_1111',
      connected: true,
      url: 'https://inst_a.relay.hermes.internal',
      routeKind: 'relay',
      profiles: [{ id: 'p1', name: 'default', description: '' }],
      sessions: [],
      groups: [],
    },
    {
      gatewayId: 'gw-clone',
      name: 'Prod Box B (Clone)',
      shortAlias: 'B',
      installId: sharedInstallId,
      fingerprint: 'fp_bbbb_2222',
      connected: true,
      url: 'https://inst_b.relay.hermes.internal',
      routeKind: 'relay',
      profiles: [{ id: 'p2', name: 'default', description: '' }],
      sessions: [],
      groups: [],
    },
  ];

  const collisions = detectCloneCollisions(cloneSlices);
  assert.equal(collisions.length, 1);
  assert.equal(collisions[0].kind, 'clone-collision');
  assert.equal(collisions[0].installId, sharedInstallId);

  const view = aggregateMultiGatewaySnapshots(cloneSlices);
  assert.equal(view.effectiveGatewayCount, 2, 'clones with same installId but distinct fingerprints must remain separate');
  assert.equal(view.profiles.length, 2);

  // Contrast: same installId + same fingerprint deduplicates safely
  const dupView = aggregateMultiGatewaySnapshots([
    cloneSlices[0],
    {
      ...cloneSlices[0],
      gatewayId: 'gw-orig-lan',
      url: 'http://192.168.1.50:9119',
      routeKind: 'lan',
    },
  ]);
  assert.equal(dupView.effectiveGatewayCount, 1);
  assert.equal(dupView.collisions[0]?.kind, 'duplicate-gateway');
});

test('Startup local-first relay account hydration: getCachedStatus, background sync, onlyConnectNew & error resilience', async () => {
  const store = createMemorySecretStore();
  let getMeCalls = 0;
  let resolveSlowGetMe;
  let notifySlowGetMeStarted;
  const slowGetMeStarted = new Promise((resolve) => {
    notifySlowGetMeStarted = resolve;
  });
  const cachedInst = {
    instanceId: 'inst_startup_1',
    hostname: 'studio-mac',
    displayName: 'Studio Mac',
    gwPubKeyHex: '44'.repeat(32),
    keyEpoch: 2,
    activePopId: 'pop-1',
    standbyPopId: null,
    activePopRegion: 'us-west',
    activePopHealthy: true,
    online: true,
    lastSeenMs: 1_700_000_000_000,
    devices: [],
  };
  const newRemoteInst = {
    ...cachedInst,
    instanceId: 'inst_startup_2',
    hostname: 'lab-linux',
    displayName: 'Lab Linux',
  };

  let getMeMode = 'normal';
  const svc = createDesktopRelayAccountService({
    getSecretStore: () => store,
    relayBridge: {
      manager: {
        getClient: () => null,
        disposeSession: () => false,
        openRpcSocketForUrl: () => {
          throw new Error('unused');
        },
      },
      registerSession: () => {
        throw new Error('unused');
      },
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: {
          userId: 'u_fast',
          email: 'fast@test.com',
          displayName: 'Fast User',
          policyId: 'pro',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
        sessionToken: 'sess_fast',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => {
        getMeCalls += 1;
        if (getMeMode === 'slow') {
          return await new Promise((resolve) => {
            resolveSlowGetMe = resolve;
            notifySlowGetMeStarted();
          });
        }
        if (getMeMode === 'outage') {
          throw new RelayAccountError('cp 503', 503);
        }
        if (getMeMode === 'unauthorized') {
          throw new RelayAccountError('unauthorized', 401);
        }
        return {
          ok: true,
          user: {
            userId: 'u_fast',
            email: 'fast@test.com',
            displayName: 'Fast User',
            policyId: 'pro',
            disabled: false,
            hasPassword: true,
            createdAtMs: 1,
          },
          instances: [cachedInst, newRemoteInst],
          devices: [{ deviceId: 'dev_1', userId: 'u_fast', instanceId: 'inst_startup_1', clientPubKeyHex: 'aa'.repeat(32), label: 'Laptop', revokedAtMs: null, revocationEpoch: 1 }],
        };
      },
    },
  });

  // Before login: cached status is signed_out without hitting getMe
  const beforeLoginCached = await svc.getCachedStatus();
  assert.equal(beforeLoginCached.loggedIn, false);
  assert.equal(getMeCalls, 0);

  await svc.login({ email: 'fast@test.com', password: 'pw' });
  const callsAfterLogin = getMeCalls;

  // After login (simulating cold restart): getCachedStatus reads SecretStore with 0 network calls
  const restartCached = await svc.getCachedStatus();
  assert.equal(getMeCalls, callsAfterLogin, 'getCachedStatus must not call remote getMe');
  assert.equal(restartCached.loggedIn, true);
  assert.equal(restartCached.user?.email, 'fast@test.com');
  assert.equal(restartCached.instances.length, 2);
  assert.equal(restartCached.devices?.length, 1);

  // Outage preserves cached instances & devices instead of wiping them to []
  getMeMode = 'outage';
  const outageView = await svc.getStatus();
  assert.equal(outageView.loggedIn, true);
  assert.equal(outageView.instances.length, 2);
  assert.equal(outageView.devices?.length, 1);

  // Controller hydrateCachedStatus immediately surfaces signed_in + seeds missing local config, then syncInBackground connects only newly added instances
  let configs = [
    {
      id: 'relay_inst_startup_1',
      name: 'Studio Mac',
      url: 'https://inst_startup_1.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_startup_1', gwPubKey: '44'.repeat(32), keyEpoch: 2 },
    },
  ];
  const syncCalls = [];
  let renderCount = 0;
  getMeMode = 'slow';
  const ctrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: () => svc.getCachedStatus(),
      relayGetAccountStatus: () => svc.getStatus(),
    }),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
    },
    render: () => {
      renderCount += 1;
    },
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  // Step 1: Hydrate locally before connect
  await ctrl.hydrateCachedStatus();
  assert.equal(ctrl.getSnapshot().status, 'signed_in');
  assert.equal(ctrl.getSnapshot().email, 'fast@test.com');
  assert.equal(configs.length, 2, 'missing cached cloud instance seeded into configs before connect');
  assert.equal(syncCalls.length, 0, 'pre-connect hydration must not invoke syncConfiguredGateways');

  // Step 2: Background sync starts without resetting status to idle or signed_out
  configs = [configs[0]];
  const bgPromise = ctrl.syncInBackground();
  assert.equal(ctrl.getSnapshot().status, 'signed_in');
  assert.equal(ctrl.getSnapshot().busy, true);

  // Coalesced ensureLoaded while background sync in flight must not double-call getMe
  await slowGetMeStarted;
  const callsDuringInflight = getMeCalls;
  const ensurePromise = ctrl.ensureLoaded();
  assert.equal(getMeCalls, callsDuringInflight);

  resolveSlowGetMe({
    ok: true,
    user: {
      userId: 'u_fast',
      email: 'fast@test.com',
      displayName: 'Fast User',
      policyId: 'pro',
      disabled: false,
      hasPassword: true,
      createdAtMs: 1,
    },
    instances: [cachedInst, newRemoteInst],
    devices: [],
  });
  await Promise.all([bgPromise, ensurePromise]);
  assert.equal(ctrl.getSnapshot().busy, false);
  assert.equal(syncCalls.length, 1);
  assert.deepEqual(syncCalls[0].connectIds, ['relay_inst_startup_2'], 'must only connect newly discovered gateway without tearing down existing gateway');
  assert.ok(renderCount >= 2);

  // 401 Unauthorized clears cached session & account cache
  getMeMode = 'unauthorized';
  const expiredView = await svc.getStatus();
  assert.equal(expiredView.loggedIn, false);
  const after401Cached = await svc.getCachedStatus();
  assert.equal(after401Cached.loggedIn, false);
  assert.equal(after401Cached.instances.length, 0);

  // Edge branches in settingsRelayActions:
  // (a) signed_out cache skips syncInBackground & short-circuits ensureLoaded(false)
  let remoteStatusCalls = 0;
  const signedOutCtrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => ({
        loggedIn: false,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        deviceId: 'dev_1',
        clientPubKeyHex: 'aa'.repeat(32),
        instances: [],
      }),
      relayGetAccountStatus: async () => {
        remoteStatusCalls += 1;
        return {
          loggedIn: false,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          deviceId: 'dev_1',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [],
        };
      },
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await signedOutCtrl.hydrateCachedStatus();
  assert.equal(signedOutCtrl.getSnapshot().status, 'signed_out');
  await signedOutCtrl.hydrateCachedStatus(); // no-op once no longer idle
  await signedOutCtrl.syncInBackground(); // no-op when signed_out
  assert.equal(remoteStatusCalls, 0);

  // ensureLoaded(false) with signed_out cache also avoids redundant remote call
  const ensureSignedOutCtrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => ({
        loggedIn: false,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        deviceId: 'dev_1',
        clientPubKeyHex: 'aa'.repeat(32),
        instances: [],
      }),
      relayGetAccountStatus: async () => {
        remoteStatusCalls += 1;
        return {
          loggedIn: false,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          deviceId: 'dev_1',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [],
        };
      },
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await ensureSignedOutCtrl.ensureLoaded(false);
  assert.equal(remoteStatusCalls, 0);

  // (b) hydrateCachedStatus when all cached instances already exist, cache throw recovery, and statusVersion race on logout
  let rejectRemote;
  let throwCached = false;
  let staleRaceResolve;
  const raceCtrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => {
        if (throwCached) throw new Error('cache read failed');
        return {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_1', email: 'c@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_1',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [cachedInst],
        };
      },
      relayGetAccountStatus: () =>
        new Promise((resolve, reject) => {
          staleRaceResolve = resolve;
          rejectRemote = reject;
        }),
      relayLogout: async () => ({ ok: true }),
    }),
    getGatewayConfigs: () => [
      {
        id: 'relay_inst_startup_1',
        name: 'Studio Mac',
        url: 'https://inst_startup_1.relay.hermes.internal',
        enabled: true,
        routeKind: 'relay',
        relay: { instanceId: 'inst_startup_1', gwPubKey: '44'.repeat(32) },
      },
    ],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  // All cached instances already present -> seedMissingCloudConfigsLocally returns without saving
  await raceCtrl.hydrateCachedStatus();
  assert.equal(raceCtrl.getSnapshot().status, 'signed_in');

  // IPC throw during refreshStatus preserves signed_in status from cache
  const errSync = raceCtrl.syncInBackground();
  rejectRemote(new Error('ipc timeout'));
  await errSync;
  assert.equal(raceCtrl.getSnapshot().status, 'signed_in');
  assert.equal(raceCtrl.getSnapshot().error, 'ipc timeout');

  // Stale refreshStatus resolving/rejecting after logout must not overwrite signed_out
  const bgBeforeLogout = raceCtrl.ensureLoaded(true);
  await raceCtrl.actions.onRelayLogout();
  staleRaceResolve({
    loggedIn: true,
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    user: { userId: 'u_1', email: 'c@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
    deviceId: 'dev_1',
    clientPubKeyHex: 'aa'.repeat(32),
    instances: [],
  });
  await bgBeforeLogout;
  assert.equal(raceCtrl.getSnapshot().status, 'signed_out');
  await raceCtrl.syncInBackground(); // no-op once loadedOnce is true

  // Stale refreshStatus rejection after logout also ignored cleanly
  const bgRejectBeforeLogout = raceCtrl.ensureLoaded(true);
  await raceCtrl.actions.onRelayLogout();
  rejectRemote(new Error('late rejection'));
  await bgRejectBeforeLogout;
  assert.equal(raceCtrl.getSnapshot().status, 'signed_out');

  // Empty login instances + stale config without relay metadata covers empty-sync & stale-without-relay-meta branches
  let staleNoMetaConfigs = [{ id: 'relay_no_meta', name: 'Old', url: 'https://old.relay.hermes.internal', enabled: true, routeKind: 'relay' }];
  const staleNoMetaCtrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayLogin: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_1', email: 'empty@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_1',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [],
        },
      }),
    }),
    getGatewayConfigs: () => staleNoMetaConfigs,
    saveGatewayConfigs: (next) => {
      staleNoMetaConfigs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await staleNoMetaCtrl.actions.onRelayLogin({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'empty@test.com', password: 'pw' });
  assert.equal(staleNoMetaConfigs.length, 0);
  await staleNoMetaCtrl.actions.onRelayLogin({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'empty@test.com', password: 'pw' });
  assert.equal(staleNoMetaConfigs.length, 0);

  // Cache hydration error & stale cached read superseded by login
  throwCached = true;
  const errCacheCtrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => {
        if (throwCached) throw new Error('cache read failed');
        return await new Promise((resolve) => {
          staleRaceResolve = resolve;
        });
      },
      relayLogin: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_1', email: 'fresh@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_1',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [],
        },
      }),
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await errCacheCtrl.hydrateCachedStatus();
  assert.equal(errCacheCtrl.getSnapshot().status, 'idle');

  throwCached = false;
  const slowCachePromise = errCacheCtrl.hydrateCachedStatus();
  await errCacheCtrl.actions.onRelayLogin({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'fresh@test.com', password: 'pw' });
  staleRaceResolve({
    loggedIn: false,
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    deviceId: 'dev_1',
    clientPubKeyHex: 'aa'.repeat(32),
    instances: [],
  });
  await slowCachePromise;
  assert.equal(errCacheCtrl.getSnapshot().status, 'signed_in');
  assert.equal(errCacheCtrl.getSnapshot().email, 'fresh@test.com');
});

test('interactive login/verifyOtp decouples slow sync & pushLocalDirectToCloud and bounds getMe timeout', async () => {
  const store = createMemorySecretStore();
  let seenGetMeArgs = null;
  const svc = createDesktopRelayAccountService({
    getSecretStore: () => store,
    relayBridge: {
      manager: { getClient: () => null, disposeSession: () => false, openRpcSocketForUrl: () => { throw new Error('unused'); } },
      registerSession: () => { throw new Error('unused'); },
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: { userId: 'u_fast', email: 'fast@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
        sessionToken: 'sess_fast',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async (input) => {
        seenGetMeArgs = input;
        throw new Error('fetch failed (UND_ERR_CONNECT_TIMEOUT)');
      },
    },
  });

  const loginOut = await svc.login({ email: 'fast@test.com', password: 'pw' });
  assert.equal(loginOut.ok, true);
  assert.equal(seenGetMeArgs?.timeoutMs, 5_000);
  assert.equal(seenGetMeArgs?.maxRetries, 1);
  assert.match(loginOut.status?.deviceId || '', /^[0-9a-f]{24}$/);
  assert.match(loginOut.status?.error || '', /UND_ERR_CONNECT_TIMEOUT/);

  // Non-blocking renderer post-auth sync: login resolves signed_in before sync/upsert deferreds settle,
  // and logout fences out late background completion.
  let resolveSync;
  let syncCalls = 0;
  let resolveUpsert;
  let refreshCalls = 0;
  let configs = [{ id: 'direct_1', name: 'Local', url: 'http://192.168.1.10:9119', enabled: true, routeKind: 'direct' }];
  const ctrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayLogin: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_fast', email: 'fast@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_fast',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [{ instanceId: 'inst_fast', hostname: 'box', gwPubKeyHex: '22'.repeat(32), activePopId: 'pop-1', activePopRegion: 'cn', activePopHealthy: true, online: true, devices: [] }],
          error: 'temporary /v1/me timeout',
        },
      }),
      relayUpsertDirectInstance: () => new Promise((r) => { resolveUpsert = r; }),
      relayGetAccountStatus: async () => {
        refreshCalls += 1;
        return {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_fast', email: 'fast@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_fast',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [],
        };
      },
      relayLogout: async () => {},
    }),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: () => {
      syncCalls += 1;
      if (syncCalls === 1) return new Promise((r) => { resolveSync = r; });
      return Promise.resolve();
    },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  const res = await ctrl.actions.onRelayLogin({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'fast@test.com', password: 'pw' });
  assert.equal(res.ok, true);
  assert.equal(ctrl.getSnapshot().status, 'signed_in');
  assert.equal(ctrl.getSnapshot().busy, false);
  assert.ok(configs.some((c) => c.id === 'relay_inst_fast'));

  // Logout before background sync/upsert resolve -> late completion must not re-sign in or clobber state
  await ctrl.actions.onRelayLogout();
  assert.equal(ctrl.getSnapshot().status, 'signed_out');
  resolveUpsert?.({
    ok: true,
    instanceId: 'inst_late',
    status: {
      loggedIn: true,
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      user: { userId: 'u_fast', email: 'fast@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
      deviceId: 'dev_fast',
      clientPubKeyHex: 'aa'.repeat(32),
      instances: [],
    },
  });
  resolveSync?.();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ctrl.getSnapshot().status, 'signed_out');
  assert.equal(refreshCalls, 0);

  // Background recovery refreshes /v1/me when initial login status was degraded, and logs errors without signing out
  let bgRefreshCalls = 0;
  let warnCount = 0;
  const recoverCtrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayLogin: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_rec', email: 'rec@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_rec',
          clientPubKeyHex: 'bb'.repeat(32),
          instances: [],
          error: 'initial /v1/me degraded',
        },
      }),
      relayGetAccountStatus: async () => {
        bgRefreshCalls += 1;
        return {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_rec', email: 'rec@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_rec',
          clientPubKeyHex: 'bb'.repeat(32),
          instances: [],
        };
      },
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => { warnCount += 1; } },
    showToast: () => {},
    t: (k) => k,
  });
  assert.equal((await recoverCtrl.actions.onRelayLogin({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'rec@test.com', password: 'pw' })).ok, true);
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(bgRefreshCalls, 1);

  const errBgCtrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayLogin: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: { userId: 'u_err', email: 'err@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          deviceId: 'dev_err',
          clientPubKeyHex: 'cc'.repeat(32),
          instances: [],
        },
      }),
      relayUpsertDirectInstance: async () => {
        throw new Error('bg upsert boom');
      },
    }),
    getGatewayConfigs: () => [{ id: 'direct_err', name: 'Local', url: 'http://192.168.1.12:9119', enabled: true, routeKind: 'direct' }],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => { warnCount += 1; } },
    showToast: () => {},
    t: (k) => k,
  });
  assert.equal((await errBgCtrl.actions.onRelayLogin({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'err@test.com', password: 'pw' })).ok, true);
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(errBgCtrl.getSnapshot().status, 'signed_in');
  assert.equal(warnCount, 1);
});

test('connectInstance caches authorizeDevice across reconnects and auto-recovers once on 403 DEVICE_NOT_AUTHORIZED', async () => {
  const store = createMemorySecretStore();
  let authDeviceCalls = 0;
  let ticketCalls = 0;
  let failNextTicketUnauth = false;
  const gwPubKeyHex = '44'.repeat(32);

  const svc = createDesktopRelayAccountService({
    getSecretStore: () => store,
    relayBridge: {
      manager: {
        getClient: () => null,
        disposeSession: () => true,
        openRpcSocketForUrl: () => { throw new Error('unused'); },
      },
      registerSession: () => ({
        connect: async () => {},
        isConnected: () => true,
      }),
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: { userId: 'u_cache', email: 'c@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        sessionToken: 'sess_cache',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => ({
        ok: true,
        user: { userId: 'u_cache', email: 'c@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        instances: [{
          instanceId: 'inst_cache',
          hostname: 'box',
          gwPubKeyHex,
          keyEpoch: 1,
          activePopId: 'pop-cn-1',
          standbyPopId: 'pop-us-1',
          activePopRegion: 'cn-east',
          activePopHealthy: true,
          devices: [],
        }],
        devices: [],
      }),
      authorizeDevice: async () => {
        authDeviceCalls += 1;
        return { ok: true };
      },
      assignClientTicket: async () => {
        ticketCalls += 1;
        if (failNextTicketUnauth) {
          failNextTicketUnauth = false;
          throw new RelayAccountError('DEVICE_NOT_AUTHORIZED', 403, 'DEVICE_NOT_AUTHORIZED');
        }
        return {
          ok: true,
          primaryPop: { popId: 'pop-cn-1', regionId: 'cn-east', wsUrl: 'wss://cn1.example/ws' },
          popTicketB64: Buffer.from('tkt').toString('base64'),
        };
      },
    },
  });

  await svc.login({ email: 'c@test.com', password: 'pw' });
  assert.equal((await svc.connectInstance({ instanceId: 'inst_cache' })).ok, true);
  assert.equal(authDeviceCalls, 1);

  // Normal reconnect (without forceRefreshPop) skips redundant authorizeDevice
  assert.equal((await svc.connectInstance({ instanceId: 'inst_cache' })).ok, true);
  assert.equal(authDeviceCalls, 1, 'normal reconnect must reuse cached device authorization');

  // If server revoked/forgot device auth (403 DEVICE_NOT_AUTHORIZED) during cached reconnect, recover once and retry ticket
  failNextTicketUnauth = true;
  assert.equal((await svc.connectInstance({ instanceId: 'inst_cache' })).ok, true);
  assert.equal(authDeviceCalls, 2, 'must re-authorize once after 403 DEVICE_NOT_AUTHORIZED');
  assert.equal(ticketCalls, 4);

  // Explicit forceRefreshPop revalidates device identity (preserves 409 DEVICE_ID_CONFLICT detection)
  assert.equal((await svc.connectInstance({ instanceId: 'inst_cache', forceRefreshPop: true })).ok, true);
  assert.equal(authDeviceCalls, 3, 'forceRefreshPop must bypass device auth cache');
});
