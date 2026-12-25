import test from 'node:test';
import assert from 'node:assert/strict';
import { RelayAccountError } from '@hermes-flux/core';

import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import {
  buildSettingsGatewayItems,
  createSettingsGatewayController,
} from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import {
  resolveAffectedRelayConfigsAfterAccessChange,
  resolveGatewayQuotaLimitFromConnectFailure,
  waitForAdmittedRelaysOnline,
} from '../../dist/renderer/gateway/relayGatewayAccessRuntime.mjs';

const GW_PUB = 'a'.repeat(64);
const PAUSED_QUOTA = {
  kind: 'paused',
  instanceId: 'inst_3',
  limit: 2,
  admittedCount: 2,
  onlineCount: 2,
  gateways: [],
};

function makeBaseState(overrides = {}) {
  return {
    gatewayUrl: '',
    username: '',
    password: '',
    profileName: 'default',
    lang: 'zh',
    gatewayConnected: false,
    gatewayConnecting: false,
    connectionAuthError: false,
    gatewayLatencyMs: 0,
    settingsGatewayId: '',
    settingsProfiles: { status: 'idle' },
    ...overrides,
  };
}

test('relayGatewayAccessRuntime helpers handle online polling, paused config filtering, and fallback quota info', async () => {
  let polls = 0;
  const woken = [];
  const online = await waitForAdmittedRelaysOnline({
    targetInstanceIds: ['inst_3', '  '],
    intervalMs: 1,
    timeoutMs: 500,
    sleep: async () => {},
    refreshAccount: async () => {
      polls += 1;
      return [{ instanceId: 'inst_3', online: polls >= 2 }];
    },
    onInstanceOnline: async (id) => {
      woken.push(id);
    },
  });
  assert.deepEqual(online, ['inst_3']);
  assert.deepEqual(woken, ['inst_3']);
  assert.equal(polls, 2);

  const affected = resolveAffectedRelayConfigsAfterAccessChange(
    [
      { id: 'relay_inst_1', name: 'A', url: 'https://inst_1.relay.hermes.internal', enabled: true, relay: { instanceId: 'inst_1', gwPubKey: GW_PUB } },
      { id: 'relay_inst_2', name: 'B', url: 'https://inst_2.relay.hermes.internal', enabled: false, relay: { instanceId: 'inst_2', gwPubKey: GW_PUB } },
    ],
    ['inst_1', 'inst_2'],
  );
  assert.deepEqual(affected, { relayIds: ['inst_1'], configIds: ['relay_inst_1'] });

  assert.equal(
    resolveGatewayQuotaLimitFromConnectFailure({ instanceId: 'inst_x', code: 'GATEWAY_RELAY_DISABLED' })?.kind,
    'paused',
  );
  assert.equal(
    resolveGatewayQuotaLimitFromConnectFailure({ instanceId: 'inst_x', code: 'OTHER' }),
    undefined,
  );
  // Real sleep timer branch + timeout exit branch
  const timedOut = await waitForAdmittedRelaysOnline({
    targetInstanceIds: ['inst_slow'],
    intervalMs: 1,
    timeoutMs: 15,
    refreshAccount: async () => [{ instanceId: 'inst_slow', online: false }],
  });
  assert.deepEqual(timedOut, []);
  assert.deepEqual(await waitForAdmittedRelaysOnline({ targetInstanceIds: ['  '], refreshAccount: async () => null }), []);
  assert.equal(resolveAffectedRelayConfigsAfterAccessChange([], [' ']).configIds.length, 0);
  assert.equal(resolveGatewayQuotaLimitFromConnectFailure({ instanceId: 'inst_x', code: 'QUOTA_MAX_GATEWAYS' })?.kind, 'max_gateways');
  assert.equal(resolveGatewayQuotaLimitFromConnectFailure({ instanceId: 'inst_x', gatewayQuotaLimit: PAUSED_QUOTA }), PAUSED_QUOTA);
  // Default intervalMs/timeoutMs branch with immediate online result (0ms wait)
  assert.deepEqual(
    await waitForAdmittedRelaysOnline({
      targetInstanceIds: ['inst_now'],
      refreshAccount: async () => [{ instanceId: 'inst_now', online: true }],
    }),
    ['inst_now'],
  );
  // relay_ prefix fallback in resolveAffectedRelayConfigsAfterAccessChange
  assert.deepEqual(
    resolveAffectedRelayConfigsAfterAccessChange(
      [{ id: 'relay_inst_pref', name: 'P', url: 'https://inst_pref.relay.hermes.internal', enabled: true }],
      ['inst_pref'],
    ),
    { relayIds: ['inst_pref'], configIds: ['relay_inst_pref'] },
  );
});

test('multiGatewayRuntime keeps authError=false on paused relay-only gateway and seamlessly connects Direct in auto mode', async () => {
  const mkRuntime = (configs) => {
    const sockets = [];
    const runtime = createMultiGatewayRuntime({
      socketFactory: () => {
        const s = { readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, addEventListener() {}, removeEventListener() {}, send() {}, close() {} };
        sockets.push(s);
        return s;
      },
      enableHeartbeat: false,
      enableLifecycleWake: false,
      resolvePassword: async () => '',
      getDesktopApi: () => ({
        relayConnectInstance: async () => ({
          ok: false,
          code: 'GATEWAY_RELAY_DISABLED',
          status: 403,
          error: 'GATEWAY_RELAY_DISABLED',
          gatewayQuotaLimit: PAUSED_QUOTA,
        }),
        authenticateGateway: async ({ url }) => {
          if (url.startsWith('http://192.168.1.9')) {
            return { ok: true, ticket: 'tkt_lan', latency: 5 };
          }
          return { ok: false, message: 'unreachable' };
        },
        proxyWebSocketUrl: (u) => u,
      }),
    });
    runtime.syncGateways(configs);
    return runtime;
  };

  // 1. Relay-only paused gateway -> authError=false & gatewayQuotaLimit preserved
  const rtOnly = mkRuntime([
    {
      id: 'relay_inst_3',
      name: 'Paused',
      url: 'https://inst_3.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      routePolicy: 'relay-only',
      relay: { instanceId: 'inst_3', gwPubKey: GW_PUB },
    },
  ]);
  await rtOnly.connectGateway('relay_inst_3');
  const slotOnly = rtOnly.getHealthSummary().slots.find((s) => s.gatewayId === 'relay_inst_3');
  assert.equal(slotOnly?.authError, false);
  assert.deepEqual(slotOnly?.gatewayQuotaLimit, PAUSED_QUOTA);
  rtOnly.dispose();

  // 2. Hybrid auto gateway with working LAN -> Direct wins, gatewayQuotaLimit cleared
  const rtHybrid = mkRuntime([
    {
      id: 'relay_inst_3',
      name: 'Hybrid',
      url: 'https://inst_3.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      routePolicy: 'auto',
      endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }],
      relay: { instanceId: 'inst_3', gwPubKey: GW_PUB },
    },
  ]);
  await rtHybrid.connectGateway('relay_inst_3');
  const slotHybrid = rtHybrid.getHealthSummary().slots.find((s) => s.gatewayId === 'relay_inst_3');
  assert.equal(slotHybrid?.authError, false);
  assert.equal(slotHybrid?.gatewayQuotaLimit, undefined);
  assert.equal(slotHybrid?.activeRouteKind, 'lan');
  rtHybrid.dispose();

  // 3. Hybrid auto gateway where Direct also fails -> returns gatewayQuotaLimit with authError=false
  const rtBothFail = createMultiGatewayRuntime({
    socketFactory: () => ({ readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, addEventListener() {}, removeEventListener() {}, send() {}, close() {} }),
    enableHeartbeat: false,
    enableLifecycleWake: false,
    resolvePassword: async () => '',
    getDesktopApi: () => ({
      relayConnectInstance: async () => ({
        ok: false,
        code: 'GATEWAY_RELAY_DISABLED',
        status: 403,
        error: 'GATEWAY_RELAY_DISABLED',
        gatewayQuotaLimit: PAUSED_QUOTA,
      }),
      authenticateGateway: async () => ({ ok: false, message: 'ECONNREFUSED' }),
      proxyWebSocketUrl: (u) => u,
    }),
  });
  rtBothFail.syncGateways([
    {
      id: 'relay_inst_3',
      name: 'HybridFail',
      url: 'https://inst_3.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      routePolicy: 'auto',
      endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }],
      relay: { instanceId: 'inst_3', gwPubKey: GW_PUB },
    },
  ]);
  await rtBothFail.connectGateway('relay_inst_3');
  const slotBothFail = rtBothFail.getHealthSummary().slots.find((s) => s.gatewayId === 'relay_inst_3');
  assert.equal(slotBothFail?.authError, false);
  assert.deepEqual(slotBothFail?.gatewayQuotaLimit, PAUSED_QUOTA);
  rtBothFail.dispose();
});

test('buildSettingsGatewayItems never maps paused relay gateway to auth_error and onReauthGateway saves offline without connecting', async () => {
  const projected = buildSettingsGatewayItems({
    configs: [
      {
        id: 'relay_inst_3',
        name: 'Paused',
        url: 'https://inst_3.relay.hermes.internal',
        enabled: true,
        routeKind: 'relay',
        relay: { instanceId: 'inst_3', gwPubKey: GW_PUB },
      },
    ],
    state: makeBaseState(),
    health: {
      slots: [
        {
          gatewayId: 'relay_inst_3',
          status: 'offline',
          connected: false,
          authError: true,
          reason: 'GATEWAY_RELAY_DISABLED',
          gatewayQuotaLimit: PAUSED_QUOTA,
        },
      ],
    },
    relayInstances: [
      { instanceId: 'inst_3', hostname: 'h3', gwPubKeyHex: GW_PUB, hasRelay: true, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, deviceCount: 0 },
    ],
  });
  assert.equal(projected[0].status, 'offline');
  assert.equal(projected[0].relayEnabled, false);
  assert.deepEqual(projected[0].gatewayQuotaLimit, PAUSED_QUOTA);

  const savedSecrets = [];
  const syncCalls = [];
  let configs = [
    {
      id: 'relay_inst_3',
      name: 'Paused',
      url: 'https://inst_3.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_3', gwPubKey: GW_PUB },
    },
  ];
  const gwCtrl = createSettingsGatewayController({
    getState: () => makeBaseState(),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getDesktopApi: () => ({
      setGatewaySecret: async (k, v) => {
        savedSecrets.push({ k, v });
        return true;
      },
      clearGatewayCookie: async () => {},
    }),
    getRelayInstances: () => [
      { instanceId: 'inst_3', hostname: 'h3', gwPubKeyHex: GW_PUB, hasRelay: true, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, deviceCount: 0 },
    ],
    testConnection: async () => ({ ok: true }),
    connect: async () => {
      throw new Error('must not connect paused remote gateway');
    },
    disconnect: () => {},
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
    },
    render: () => {},
    t: (k) => k,
    bootLog: { warn() {} },
    showToast: () => {},
    runBusy: async (fn) => fn(),
  });
  const res = await gwCtrl.actions.onReauthGateway(
    'relay_inst_3',
    { username: 'admin', password: 'secret-value' },
    { saveOfflineOnly: true },
  );
  assert.equal(res.ok, true);
  assert.equal(savedSecrets.length, 1);
  assert.equal(syncCalls.length, 1);
  assert.equal(syncCalls[0].connectIds, undefined);

  // Hybrid paused gateway still triggers connect (Direct available)
  configs = [
    {
      id: 'relay_inst_3',
      name: 'HybridPaused',
      url: 'https://inst_3.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }],
      relay: { instanceId: 'inst_3', gwPubKey: GW_PUB },
    },
  ];
  await gwCtrl.actions.onReauthGateway('relay_inst_3', { username: 'admin', password: 'pw2' });
  assert.deepEqual(syncCalls[1].connectIds, ['relay_inst_3']);
});

test('settingsRelayActions.onRelayUpdateGatewayAccess handles 429, disconnects paused, and wakes admitted', async () => {
  let status = {
    loggedIn: true,
    controlPlaneUrl: 'https://broker.example',
    deviceId: 'dev_self',
    maxRelayGateways: 2,
    user: { userId: 'u1', email: 'u@example.com', displayName: 'U', policyId: 'free' },
    instances: [
      { instanceId: 'inst_1', hostname: 'h1', gwPubKeyHex: GW_PUB, hasRelay: true, relayEnabled: true, online: true, activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, devices: [] },
      { instanceId: 'inst_2', hostname: 'h2', gwPubKeyHex: GW_PUB, hasRelay: true, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, devices: [] },
    ],
    devices: [],
  };
  const disconnected = [];
  const syncCalls = [];
  let updateResult = { ok: false, statusCode: 429, retryAfterSec: 12, error: 'RATE_LIMITED' };
  const configs = [
    { id: 'relay_inst_1', name: 'One', url: 'https://inst_1.relay.hermes.internal', enabled: true, routeKind: 'relay', relay: { instanceId: 'inst_1', gwPubKey: GW_PUB } },
    { id: 'relay_inst_2', name: 'Two', url: 'https://inst_2.relay.hermes.internal', enabled: true, routeKind: 'relay', relay: { instanceId: 'inst_2', gwPubKey: GW_PUB } },
  ];
  const ctrl = createSettingsRelayController({
    getState: () => makeBaseState(),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: () => ({ ok: true }),
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
    },
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => status,
      relayGetAccountStatus: async () => status,
      relayUpdateGatewayAccess: async () => updateResult,
      relayDisconnectInstance: async (id) => {
        disconnected.push(id);
      },
    }),
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k, p) => (p ? `${k}:${JSON.stringify(p)}` : k),
  });
  await ctrl.hydrateCachedStatus();
  assert.equal(ctrl.getSnapshot().maxRelayGateways, 2);

  // 429 returns rate limit message
  const r429 = await ctrl.actions.onRelayUpdateGatewayAccess(['inst_2']);
  assert.equal(r429.ok, false);
  assert.match(r429.message, /12/);

  // 200 swaps inst_1 -> inst_2
  const updatedStatus = {
    ...status,
    instances: [
      { ...status.instances[0], relayEnabled: false, online: false },
      { ...status.instances[1], relayEnabled: true, online: false },
    ],
  };
  updateResult = { ok: true, status: updatedStatus };
  status = {
    ...updatedStatus,
    instances: [
      updatedStatus.instances[0],
      { ...updatedStatus.instances[1], online: true },
    ],
  };
  const rOk = await ctrl.actions.onRelayUpdateGatewayAccess(['inst_2']);
  assert.equal(rOk.ok, true);
  assert.deepEqual(disconnected, ['inst_1']);
  assert.deepEqual(syncCalls[0].disconnectIds, ['relay_inst_1']);
  for (let i = 0; i < 8; i += 1) await Promise.resolve();

  // Missing bridge & 401/generic/throw/no-status fallback branches
  updateResult = { ok: false, statusCode: 401, error: 'expired', status: { ...status, loggedIn: false, user: undefined, instances: [] } };
  assert.equal((await ctrl.actions.onRelayUpdateGatewayAccess(['inst_2'])).ok, false);

  await ctrl.hydrateCachedStatus();
  updateResult = { ok: false, statusCode: 429, error: 'RATE_LIMITED' };
  assert.match((await ctrl.actions.onRelayUpdateGatewayAccess(['inst_2'])).message, /relayLimitRateLimitNoTimer/);

  updateResult = { ok: true };
  assert.equal((await ctrl.actions.onRelayUpdateGatewayAccess(['inst_2'])).ok, true);

  const ctrlThrow = createSettingsRelayController({
    getState: () => makeBaseState(),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    getDesktopApi: () => ({
      relayUpdateGatewayAccess: async () => { throw new Error('boom'); },
    }),
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k) => k,
  });
  assert.equal((await ctrlThrow.actions.onRelayUpdateGatewayAccess(['inst_2'])).message, 'boom');

  // Missing bridge, hybrid paused re-arbitration, error without statusCode, and refreshAccount throw
  const ctrlNoBridge = createSettingsRelayController({
    getState: () => makeBaseState(),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    getDesktopApi: () => ({}),
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k) => k,
  });
  assert.equal((await ctrlNoBridge.actions.onRelayUpdateGatewayAccess(['inst_1'])).ok, false);

  const hybridSync = [];
  let refreshThrows = true;
  const ctrlHybrid = createSettingsRelayController({
    getState: () => makeBaseState(),
    getGatewayConfigs: () => [
      { id: 'relay_inst_1', name: 'H', url: 'https://inst_1.relay.hermes.internal', enabled: true, routeKind: 'relay', endpoints: [{ id: 'e1', kind: 'lan', url: 'http://192.168.1.9:9119', enabled: true }], relay: { instanceId: 'inst_1', gwPubKey: GW_PUB } },
      { id: 'relay_inst_2', name: 'T', url: 'https://inst_2.relay.hermes.internal', enabled: true, routeKind: 'relay', relay: { instanceId: 'inst_2', gwPubKey: GW_PUB } },
    ],
    saveGatewayConfigs: () => ({ ok: true }),
    syncConfiguredGateways: async (o) => { hybridSync.push(o); },
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => ({
        ...status,
        instances: [
          { instanceId: 'inst_1', hostname: 'h1', gwPubKeyHex: GW_PUB, relayEnabled: true, online: true, activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, devices: [] },
          { instanceId: 'inst_2', hostname: 'h2', gwPubKeyHex: GW_PUB, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, devices: [] },
        ],
      }),
      relayGetAccountStatus: async () => {
        if (refreshThrows) { refreshThrows = false; throw new Error('temp'); }
        return {
          ...status,
          instances: [
            { instanceId: 'inst_1', hostname: 'h1', gwPubKeyHex: GW_PUB, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, devices: [] },
            { instanceId: 'inst_2', hostname: 'h2', gwPubKeyHex: GW_PUB, relayEnabled: true, online: true, activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, devices: [] },
          ],
        };
      },
      relayUpdateGatewayAccess: async () => ({ ok: true }),
      relayDisconnectInstance: async () => {},
    }),
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k) => k,
  });
  await ctrlHybrid.hydrateCachedStatus();
  assert.equal((await ctrlHybrid.actions.onRelayUpdateGatewayAccess(['inst_2'])).ok, true);
  assert.deepEqual(hybridSync[0].connectIds, ['relay_inst_1']);

  // Direct-originated gateway with custom cfg.id auto-connects when admitted
  const customCfgSync = [];
  let customRefreshCalls = 0;
  const ctrlCustomId = createSettingsRelayController({
    getState: () => makeBaseState(),
    getGatewayConfigs: () => [
      { id: 'gw_office_custom', name: 'Office', url: 'http://192.168.1.9:9119', enabled: true, routeKind: 'direct', relay: { instanceId: 'inst_2', gwPubKey: GW_PUB } },
    ],
    saveGatewayConfigs: () => ({ ok: true }),
    syncConfiguredGateways: async (o) => { customCfgSync.push(o); },
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => ({
        ...status,
        instances: [
          { instanceId: 'inst_2', hostname: 'h2', gwPubKeyHex: GW_PUB, hasRelay: true, relayEnabled: false, online: false, activePopId: null, activePopRegion: null, activePopHealthy: false, devices: [] },
        ],
      }),
      relayGetAccountStatus: async () => {
        customRefreshCalls += 1;
        return {
          ...status,
          instances: [
            { instanceId: 'inst_2', hostname: 'h2', gwPubKeyHex: GW_PUB, hasRelay: true, relayEnabled: true, online: true, activePopId: 'p1', activePopRegion: 'us', activePopHealthy: true, devices: [] },
          ],
        };
      },
      relayUpdateGatewayAccess: async () => ({ ok: true }),
      relayDisconnectInstance: async () => {},
    }),
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k) => k,
  });
  await ctrlCustomId.hydrateCachedStatus();
  assert.equal((await ctrlCustomId.actions.onRelayUpdateGatewayAccess(['inst_2'])).ok, true);
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  assert.equal(customRefreshCalls, 1);
  assert.deepEqual(customCfgSync[0].connectIds, ['gw_office_custom']);

  const ctrlGenericErr = createSettingsRelayController({
    getState: () => makeBaseState(),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    getDesktopApi: () => ({ relayUpdateGatewayAccess: async () => ({ ok: false }) }),
    render: () => {},
    bootLog: { warn() {} },
    showToast: () => {},
    t: (k) => k,
  });
  assert.equal((await ctrlGenericErr.actions.onRelayUpdateGatewayAccess(['inst_2'])).message, 'settings.cloudActionFailed');
});

test('desktop relayAccountService.updateGatewayAccess covers 400/401/200/429/session-clear and connectInstance gatewayQuotaLimit', async () => {
  const secretMap = new Map();
  const secretStore = {
    async setSecret(k, v) { secretMap.set(k, v); return true; },
    async getSecret(k) { return secretMap.get(k) ?? null; },
    async getSecretWithStatus(k) { return secretMap.has(k) ? { status: 'ok', value: secretMap.get(k) } : { status: 'missing' }; },
    getFailedDecryptKeys() { return []; },
    async deleteSecret(k) { return secretMap.delete(k); },
  };
  let updateImpl = async () => ({
    ok: true,
    limit: 2,
    admittedCount: 1,
    admittedInstanceIds: ['inst_a'],
    pausedInstanceIds: ['inst_b'],
    stoppedInstanceIds: ['inst_b'],
  });
  const accountClient = {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_d1',
        expiresAtMs: Date.now() + 60_000,
        user: { userId: 'u1', email: 'd@test.com', displayName: 'D', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      };
    },
    async getMe() {
      return {
        ok: true,
        user: { userId: 'u1', email: 'd@test.com', displayName: 'D', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: { max_clients: 3, max_gateways: 2 },
        instances: [
          { instanceId: 'inst_a', hostname: 'ha', gwPubKeyHex: GW_PUB, keyEpoch: 1, relayEnabled: true, activePopId: 'p1', standbyPopId: null, activePopRegion: 'us', activePopHealthy: true, devices: [] },
        ],
        devices: [],
      };
    },
    async authorizeDevice() {
      return { ok: true, device: { deviceId: 'self', userId: 'u1', instanceId: 'inst_a', clientPubKeyHex: 'b'.repeat(64), label: 'self', revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket() {
      throw new RelayAccountError('GATEWAY_RELAY_DISABLED', 403, 'GATEWAY_RELAY_DISABLED', {
        instanceId: 'inst_a',
        limit: 2,
        admittedCount: 2,
        onlineCount: 2,
        gateways: [],
      });
    },
    async updateGatewayAccess(input) { return updateImpl(input); },
    async logout() { return { ok: true }; },
  };
  const svc = createDesktopRelayAccountService({
    relayBridge: {
      manager: {
        registerSession: () => ({ connect: async () => {}, isConnected: () => true, dispose: () => {} }),
        getClient: () => null,
        disposeSession: () => {},
        disposeAll: () => {},
        disconnectSession: () => false,
      },
      disposeAll: () => {},
    },
    getSecretStore: () => secretStore,
    accountClient,
    deviceLabel: 'Desk-GW',
    platform: 'windows',
  });

  // 400 invalid input & 401 signed out
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: 'nope' })).statusCode, 400);
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_a'] })).statusCode, 401);

  await svc.login({ email: 'd@test.com', password: 'pw' });
  const r200 = await svc.updateGatewayAccess({ admittedInstanceIds: [' inst_a ', ''] });
  assert.equal(r200.ok, true);
  assert.equal(r200.limit, 2);
  assert.deepEqual(r200.pausedInstanceIds, ['inst_b']);

  // connectInstance exposes gatewayQuotaLimit on 403 GATEWAY_RELAY_DISABLED
  const connRes = await svc.connectInstance({ instanceId: 'inst_a', gwPubKeyHex: GW_PUB });
  assert.equal(connRes.ok, false);
  assert.equal(connRes.gatewayQuotaLimit?.kind, 'paused');

  // 429 rate limited
  updateImpl = async () => { throw new RelayAccountError('RATE_LIMITED', 429, 'RATE_LIMITED', { retryAfterSec: 9 }); };
  const r429 = await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_a'] });
  assert.equal(r429.statusCode, 429);
  assert.equal(r429.retryAfterSec, 9);

  // Generic 500 error & non-RelayAccountError throw & missing ok/pausedInstanceIds
  updateImpl = async () => { throw new Error('network boom'); };
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_a'] })).ok, false);
  updateImpl = async () => ({ limit: 2, admittedCount: 0, admittedInstanceIds: [], pausedInstanceIds: undefined });
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: [] })).ok, true);
  updateImpl = async () => { throw new RelayAccountError('FAIL', 500, 'SERVER_ERROR', {}); };
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_a'] })).statusCode, 500);

  // 401 unauthorized clears stored session
  updateImpl = async () => { throw new RelayAccountError('UNAUTHORIZED', 401, 'UNAUTHORIZED', {}); };
  const r401 = await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_a'] });
  assert.equal(r401.statusCode, 401);
  assert.equal(r401.status?.loggedIn, false);
  svc.disposeAll();
});
