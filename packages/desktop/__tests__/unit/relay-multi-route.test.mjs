import assert from 'node:assert/strict';
import test from 'node:test';
import { createRelayAccountClient } from '@hermes-flux/core';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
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
