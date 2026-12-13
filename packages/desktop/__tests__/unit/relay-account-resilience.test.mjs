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
    applyLegacyGatewayDraft: () => {},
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
