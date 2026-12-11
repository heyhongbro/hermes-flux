import assert from 'node:assert/strict';
import test from 'node:test';
import { createRelayAccountClient } from '@hermes-flux/core';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';
import { createSettingsGatewayController } from '../../dist/renderer/services/settingsGatewayActions.mjs';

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

test('keyEpoch rotation accepts higher epoch, rejects same-epoch key swap, and merges direct + relay by installId', async () => {
  const store = createMemorySecretStore();
  let gwPubKeyHex = '11'.repeat(32);
  let keyEpoch = 1;
  let clearedIds = [];
  let endpointsState = [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.50:18789', label: 'LAN', enabled: true }];
  let routePolicyState = 'auto';

  const makeMeInstance = () => ({
    instanceId: 'inst_unified_1',
    installId: 'install_shared_abc',
    hostname: 'unified-host',
    displayName: 'Unified Host',
    gwPubKeyHex,
    keyEpoch,
    hasRelay: true,
    endpoints: endpointsState,
    routePolicy: routePolicyState,
    activePopId: 'pop-us-1',
    standbyPopId: null,
    activePopRegion: 'us-west',
    activePopHealthy: true,
    online: true,
    devices: [],
  });

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { userId: 'u1', email: 'u@example.com', displayName: 'U', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
            sessionToken: 'sess_tok',
            expiresAtMs: Date.now() + 3600_000,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { userId: 'u1', email: 'u@example.com', displayName: 'U', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
            quotaPolicy: {},
            usage: { monthlyBytes: 0, limitBytes: 1000 },
            instances: [makeMeInstance()],
            devices: [],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/instances/inst_unified_1/endpoints') && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body));
        endpointsState = parsed.endpoints.map((ep, idx) => ({ ...ep, id: ep.id || `ep_${idx}`, enabled: ep.enabled !== false }));
        routePolicyState = parsed.routePolicy || 'auto';
        return new Response(JSON.stringify({ ok: true, instanceId: 'inst_unified_1', endpoints: endpointsState, routePolicy: routePolicyState }), { status: 200 });
      }
      if (u.endsWith('/devices')) {
        return new Response(JSON.stringify({ ok: true, device: { deviceId: 'dev_1', userId: 'u1', instanceId: 'inst_unified_1', clientPubKeyHex: 'aa'.repeat(32), label: 'Win', revokedAtMs: null, revocationEpoch: 0 } }), { status: 200 });
      }
      if (u.endsWith('/v1/scheduler/assign')) {
        return new Response(
          JSON.stringify({
            primaryPop: { popId: 'pop-us-1', wsUrl: 'wss://us1.relay.hermesflux.com', regionId: 'us-west' },
            standbyPop: null,
            popTicketB64: Buffer.from('ticket').toString('base64'),
            popManifestB64: Buffer.from('manifest').toString('base64'),
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    },
  });

  const svc = createDesktopRelayAccountService({
    getSecretStore: () => store,
    accountClient,
    transportFactory: () => ({}),
    relayBridge: {
      manager: {
        clearPinnedGwKey(id) {
          clearedIds.push(id);
        },
        getClient() {
          return null;
        },
      },
      registerSession() {
        return {
          isConnected: () => false,
          async connect() {},
          disconnect() {},
        };
      },
      disconnectSession() {
        return true;
      },
      disposeAll() {},
    },
  });

  assert.equal((await svc.login({ email: 'u@example.com', password: 'pw' })).ok, true);
  // First TOFU pin at keyEpoch=1
  assert.equal((await svc.connectInstance({ instanceId: 'inst_unified_1', gwPubKeyHex: '11'.repeat(32), keyEpoch: 1 })).ok, true);

  // Same-epoch key swap MUST be rejected (MITM protection)
  const badSwap = await svc.connectInstance({ instanceId: 'inst_unified_1', gwPubKeyHex: '22'.repeat(32), keyEpoch: 1 });
  assert.equal(badSwap.ok, false);
  assert.match(badSwap.error, /gwPubKey mismatch/i);

  // Higher keyEpoch=2 rotation MUST be accepted and clear previous in-memory pin
  gwPubKeyHex = '22'.repeat(32);
  keyEpoch = 2;
  const goodRotate = await svc.connectInstance({ instanceId: 'inst_unified_1', gwPubKeyHex: '22'.repeat(32), keyEpoch: 2 });
  assert.equal(goodRotate.ok, true);
  assert.deepEqual(clearedIds, ['inst_unified_1']);

  // Route update persists
  const routeRes = await svc.updateInstanceRoutes({
    instanceId: 'inst_unified_1',
    endpoints: [{ kind: 'tailscale', url: 'http://100.64.0.9:18789', label: 'TS', enabled: true }],
    routePolicy: 'relay-only',
  });
  assert.equal(routeRes.ok, true);
  assert.equal(routeRes.status.instances[0].routePolicy, 'relay-only');
  assert.equal(routeRes.status.instances[0].endpoints[0].url, 'http://100.64.0.9:18789');

  // settingsRelayActions merges pre-existing direct config by installId without creating duplicate cards
  let gatewayConfigs = [
    { id: 'gw_direct_1', name: 'Old Direct', url: 'http://192.168.1.50:18789', installId: 'install_shared_abc', routeKind: 'lan', enabled: true, username: 'admin' },
  ];
  const ctrl = createSettingsRelayController({
    getState: () => ({ settingsGatewayId: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayRefreshInstances: async () => svc.refreshInstances(),
      relayUpdateInstanceRoutes: (input) => svc.updateInstanceRoutes(input),
    }),
    getGatewayConfigs: () => gatewayConfigs,
    saveGatewayConfigs: (next) => { gatewayConfigs = [...next]; return { ok: true }; },
    syncConfiguredGateways: async () => {},
    applyLegacyGatewayDraft: () => {},
    connect: async () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  await ctrl.actions.onRelayRefreshInstances();
  assert.equal(gatewayConfigs.length, 1);
  assert.equal(gatewayConfigs[0].id, 'relay_inst_unified_1');
  assert.equal(gatewayConfigs[0].installId, 'install_shared_abc');
  assert.equal(gatewayConfigs[0].username, 'admin');
  assert.equal(gatewayConfigs[0].endpoints.some((e) => e.url === 'http://192.168.1.50:18789'), true);
  assert.equal(gatewayConfigs[0].endpoints.some((e) => e.url === 'http://100.64.0.9:18789'), true);
});

test('multiGatewayRuntime arbitrates direct vs relay endpoints by routePolicy', async () => {
  const attemptedUrls = [];
  let relayConnects = 0;
  let directOk = true;
  const rt = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      relayConnectInstance: async () => {
        relayConnects += 1;
        return { ok: true, gatewayUrl: 'https://inst_rt.relay.hermes.internal' };
      },
      authenticateGateway: async ({ url }) => {
        attemptedUrls.push(url);
        if (!url.includes('.relay.') && !directOk) {
          return { ok: false, message: 'ECONNREFUSED', authError: false };
        }
        return { ok: true, ticket: `tkt_${url.includes('.relay.') ? 'relay' : 'direct'}`, latency: 5, installId: 'install_rt_1' };
      },
      httpProxy: async ({ baseUrl, path }) => ({ baseUrl, path }),
    }),
    resolvePassword: async () => 'pw',
    socketFactory: () => ({ readyState: 1, send() {}, close() {} }),
  });

  // Auto: direct wins without touching relay
  rt.syncGateways([
    {
      id: 'relay_inst_rt',
      name: 'RT',
      url: 'https://inst_rt.relay.hermes.internal',
      installId: 'install_rt_1',
      routeKind: 'relay',
      routePolicy: 'auto',
      endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.8:18789', enabled: true }],
      relay: { instanceId: 'inst_rt', gwPubKey: '11'.repeat(32), keyEpoch: 1 },
    },
  ]);
  await rt.connectGateway('relay_inst_rt');
  assert.equal(relayConnects, 0);
  assert.deepEqual(attemptedUrls, ['http://192.168.1.8:18789']);
  assert.equal(rt.getSlot('relay_inst_rt').ticket, 'tkt_direct');

  // Auto when direct fails -> falls back to relay
  attemptedUrls.length = 0;
  directOk = false;
  await rt.connectGateway('relay_inst_rt');
  assert.equal(relayConnects, 1);
  assert.equal(rt.getSlot('relay_inst_rt').ticket, 'tkt_relay');

  // relay-only skips direct completely
  attemptedUrls.length = 0;
  rt.syncGateways([
    {
      id: 'relay_inst_rt',
      name: 'RT',
      url: 'https://inst_rt.relay.hermes.internal',
      installId: 'install_rt_1',
      routeKind: 'relay',
      routePolicy: 'relay-only',
      endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.8:18789', enabled: true }],
      relay: { instanceId: 'inst_rt', gwPubKey: '11'.repeat(32), keyEpoch: 1 },
    },
  ]);
  directOk = true;
  await rt.connectGateway('relay_inst_rt');
  assert.deepEqual(attemptedUrls, ['https://inst_rt.relay.hermes.internal']);
  rt.dispose();
});

test('onAddGateway merges matching installId, syncs multi-address endpoints without password, and pulls direct Cloud instances', async () => {
  let configs = [
    {
      id: 'gw_existing',
      name: 'Existing Box',
      url: 'http://192.168.1.20:9119',
      username: 'admin',
      profileName: 'default',
      enabled: true,
      installId: 'inst_shared_xyz',
      endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.20:9119', enabled: true }],
    },
  ];
  const cloudSyncCalls = [];
  const gwCtrl = createSettingsGatewayController({
    getState: () => ({ settingsGatewayId: 'gw_existing', activeGatewayId: 'gw_existing', activeFocus: { type: 'empty' }, profileName: 'default' }),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    testConnection: async () => ({ ok: true, latency: 7, installId: 'inst_shared_xyz' }),
    connect: async () => {},
    disconnect: () => {},
    onSyncDirectToCloud: async (input) => {
      cloudSyncCalls.push(input);
      return { ok: true, instanceId: 'cloud_inst_99' };
    },
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (fn) => fn(),
    applyLegacyGatewayDraft: () => {},
  });

  // Adding a second address for the same installId merges into gw_existing instead of creating a duplicate entry
  const res = await gwCtrl.actions.onAddGateway({
    name: 'Existing Box Tailscale',
    url: 'http://100.64.0.20:9119',
    username: 'admin',
    password: 'super-secret-password',
    profileName: 'default',
    endpoints: [
      { id: 'ep_ts', kind: 'tailscale', url: 'http://100.64.0.20:9119', enabled: true },
      { id: 'ep_pub', kind: 'public', url: 'https://gw.example.com', enabled: true },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(configs.length, 1, 'Matching installId must merge instead of duplicating');
  assert.equal(configs[0].id, 'gw_existing');
  assert.ok(configs[0].endpoints.some((e) => e.url === 'http://192.168.1.20:9119'));
  assert.ok(configs[0].endpoints.some((e) => e.url === 'http://100.64.0.20:9119'));
  assert.ok(configs[0].endpoints.some((e) => e.url === 'https://gw.example.com'));
  assert.equal(cloudSyncCalls.length, 1);
  assert.equal(cloudSyncCalls[0].installId, 'inst_shared_xyz');
  assert.equal('password' in cloudSyncCalls[0], false, 'Gateway password must never be sent to Cloud');

  // Direct-only Cloud instances restored on fresh client refresh
  let freshConfigs = [];
  const relayCtrl = createSettingsRelayController({
    getState: () => ({ settingsGatewayId: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayRefreshInstances: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          email: 'u@example.com',
          instances: [
            {
              instanceId: 'cloud_direct_only',
              installId: 'inst_direct_99',
              hostname: 'home-direct',
              displayName: 'Home Direct',
              gwPubKeyHex: '',
              hasRelay: false,
              endpoints: [
                { id: 'ep1', kind: 'lan', url: 'http://192.168.2.5:9119', enabled: true },
                { id: 'ep2', kind: 'public', url: 'https://home.example.com', enabled: true },
              ],
              routePolicy: 'auto',
              activePopId: null,
              activePopRegion: null,
              activePopHealthy: false,
              online: false,
              devices: [],
            },
          ],
        },
      }),
    }),
    getGatewayConfigs: () => freshConfigs,
    saveGatewayConfigs: (next) => {
      freshConfigs = [...next];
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
  await relayCtrl.actions.onRelayRefreshInstances();
  assert.equal(freshConfigs.length, 1);
  assert.equal(freshConfigs[0].installId, 'inst_direct_99');
  assert.equal(freshConfigs[0].url, 'http://192.168.2.5:9119');
  assert.equal(freshConfigs[0].endpoints.length, 2);
});

test('multiGatewayRuntime uses 1-RTT probeOnly, falls back to relay on transient winner auth failure, and tracks activeRouteKind', async () => {
  const authCalls = [];
  const relayCalls = [];
  let winnerAuthShouldFailTransiently = true;

  const rt = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      relayConnectInstance: async (input) => {
        relayCalls.push(input);
        return { ok: true, gatewayUrl: 'https://inst_probe.relay.hermes.internal', popId: 'pop-cn-1', regionId: 'cn-east' };
      },
      authenticateGateway: async ({ url, probeOnly }) => {
        authCalls.push({ url, probeOnly: Boolean(probeOnly) });
        if (probeOnly) {
          return { ok: true, latency: url.includes('.relay.') ? 90 : 25, installId: 'install_probe_1', version: '0.24.0' };
        }
        if (!url.includes('.relay.') && winnerAuthShouldFailTransiently) {
          return { ok: false, message: 'ECONNRESET during login', authError: false };
        }
        return {
          ok: true,
          ticket: url.includes('.relay.') ? 'tkt_relay_fallback' : 'tkt_direct_full',
          latency: url.includes('.relay.') ? 95 : 22,
          installId: 'install_probe_1',
          version: '0.24.0',
        };
      },
      httpProxy: async () => ({}),
    }),
    resolvePassword: async () => 'pw',
    socketFactory: () => ({ readyState: 1, send() {}, close() {} }),
  });

  rt.syncGateways([
    {
      id: 'relay_inst_probe',
      name: 'Probe GW',
      url: 'https://fn.hermesflux.com:1519',
      routeKind: 'direct',
      routePolicy: 'auto',
      endpoints: [{ id: 'ep_pub', kind: 'public', url: 'https://fn.hermesflux.com:1519', enabled: true }],
      relay: { instanceId: 'inst_probe', gwPubKey: '11'.repeat(32), keyEpoch: 1 },
    },
  ]);

  await rt.connectGateway('relay_inst_probe');
  assert.equal(authCalls[0].probeOnly, true);
  assert.equal(authCalls[0].url, 'https://fn.hermesflux.com:1519');
  assert.equal(rt.getSlot('relay_inst_probe').ticket, 'tkt_relay_fallback');
  assert.equal(rt.getSlot('relay_inst_probe').activeRouteKind, 'relay');
  assert.equal(rt.getHealthSummary().slots[0].activeRouteKind, 'relay');

  // Transient winner failure puts direct on cooldown so immediate reconnect stays stably on relay without flapping or spurious forceRefreshPop
  winnerAuthShouldFailTransiently = false;
  authCalls.length = 0;
  await rt.connectGateway('relay_inst_probe');
  assert.equal(rt.getSlot('relay_inst_probe').ticket, 'tkt_relay_fallback');
  assert.equal(rt.getSlot('relay_inst_probe').activeRouteKind, 'relay');
  assert.equal(relayCalls.every((c) => !c.forceRefreshPop), true);
  rt.dispose();
});

test('resolveGatewayUrlFromRuntime prefers activeEndpointUrl over synthetic relay config.url when direct wins', async () => {
  const { resolveGatewayUrlFromRuntime } = await import('../../dist/renderer/gateway/multiGatewayCoordinator.mjs');
  const rt = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      relayConnectInstance: async () => ({ ok: true, gatewayUrl: 'https://inst_url.relay.hermes.internal' }),
      authenticateGateway: async ({ url }) => ({
        ok: true,
        ticket: `tkt_${url.includes('.relay.') ? 'relay' : 'direct'}`,
        latency: 15,
        installId: 'install_url_1',
      }),
      httpProxy: async ({ baseUrl, path }) => ({ baseUrl, path }),
    }),
    resolvePassword: async () => 'pw',
    socketFactory: () => ({ readyState: 1, send() {}, close() {} }),
  });

  rt.syncGateways([
    {
      id: 'relay_inst_url',
      name: 'Merged GW',
      url: 'https://inst_url.relay.hermes.internal',
      routeKind: 'relay',
      routePolicy: 'auto',
      endpoints: [{ id: 'ep_pub', kind: 'public', url: 'https://fn.hermesflux.com:1519', enabled: true }],
      relay: { instanceId: 'inst_url', gwPubKey: '11'.repeat(32), keyEpoch: 1 },
    },
  ]);

  await rt.connectGateway('relay_inst_url');
  assert.equal(rt.getSlot('relay_inst_url').activeRouteKind, 'direct');
  assert.equal(rt.getSlot('relay_inst_url').activeEndpointUrl, 'https://fn.hermesflux.com:1519');
  assert.equal(
    resolveGatewayUrlFromRuntime(rt, () => ({ gatewayUrl: '' }), 'relay_inst_url'),
    'https://fn.hermesflux.com:1519',
  );
  rt.dispose();
});
