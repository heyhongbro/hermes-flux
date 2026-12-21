import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_CACHE_GATEWAY_ID,
  ROOM_CACHE_GATEWAY_ID,
} from '@hermes-flux/core';
import {
  clearRuntimeGatewaySecrets,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';
import {
  buildSettingsGatewayItems,
  createSettingsGatewayController,
  resolveSelectedGatewayIdFromState,
} from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';
import {
  formatSessionTime,
  hydrateAvatarCacheFromStorage,
  mergeAvatarsIntoCache,
  normalizeAvatarCacheKey,
  persistMultiGatewayAgentsToCache,
  persistMultiGatewayAvatarsToCache,
  persistMultiGatewaySessionsToCache,
  restoreMultiGatewayCacheSnapshot,
  toCachedMessage,
  toMessageViewModel,
} from '../../dist/renderer/cache/desktopCacheBridge.mjs';

function makeBaseAppState(overrides = {}) {
  return {
    lang: 'en',
    gatewayUrl: '',
    username: '',
    password: '',
    profileName: 'default',
    gatewayConnected: false,
    gatewayConnecting: false,
    connectionAuthError: false,
    connectionPhase: 'unconfigured',
    connectionReason: '',
    connectionReconnectAttempt: 0,
    manualDisconnected: false,
    activeEntityGatewayOffline: false,
    gatewayCount: 0,
    settingsGatewayId: '',
    settingsProfiles: { status: 'idle' },
    activeFocus: undefined,
    activeGatewayId: undefined,
    gatewayHealthSummary: undefined,
    profiles: [],
    sessions: [],
    archivedSessions: [],
    groupRooms: [],
    projects: [],
    activeSessionId: '',
    messages: [],
    testStatus: null,
    ...overrides,
  };
}

test('settingsGatewayActions branches: status projection, add/update/merge/remove/reauth, cloud sync & error paths', async () => {
  clearRuntimeGatewaySecrets();
  let configs = [];
  const state = makeBaseAppState({
    gatewayUrl: 'http://127.0.0.1:8080',
    username: 'legacy-u',
    password: 'legacy-p',
    connectionAuthError: true,
    settingsGatewayId: 'gw_direct_1',
  });
  const warnings = [];
  const clearedCookies = [];
  let syncCalls = [];
  let connectCalls = 0;

  const desktopApi = {
    getGatewaySecret: async () => null,
    setGatewaySecret: async () => true,
    deleteGatewaySecret: async () => true,
    clearGatewayCookie: async (u) => {
      clearedCookies.push(u);
    },
    relayDisconnectInstance: async () => {},
  };

  // Pure projection helpers
  assert.equal(
    resolveSelectedGatewayIdFromState({ settingsGatewayId: 'gw_2', activeFocus: undefined, activeGatewayId: undefined }, [
      { id: 'gw_1', name: 'G1', url: 'http://a', enabled: true, routeKind: 'direct' },
      { id: 'gw_2', name: 'G2', url: 'http://b', enabled: true, routeKind: 'direct' },
    ]),
    'gw_2',
  );

  const projected = buildSettingsGatewayItems({
    configs: [
      { id: 'gw_1', name: 'G1', url: 'http://a', enabled: true, routeKind: 'direct', installId: 'inst_1' },
      { id: 'relay_r2', name: 'R2', url: 'relay://r2.relay.hermes.local', enabled: true, routeKind: 'relay' },
    ],
    state: makeBaseAppState({ connectionAuthError: true, password: 'pw' }),
    health: {
      slots: [
        {
          gatewayId: 'gw_1',
          connected: false,
          authError: true,
          status: 'error',
          activeEndpointUrl: 'http://a',
          protocolMode: 'ws',
        },
      ],
    },
    relayInstances: [
      {
        instanceId: 'r1',
        installId: 'inst_1',
        hostname: 'h1',
        gwPubKeyHex: 'a'.repeat(64),
        endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.2:8080', enabled: true }],
        routePolicy: 'auto',
        activePopRegion: 'iad',
        activePopHealthy: true,
      },
      {
        instanceId: 'r2',
        hostname: 'h2',
        gwPubKeyHex: '',
        hasRelay: true,
        online: false,
      },
    ],
  });
  assert.equal(projected[0].status, 'auth_error');
  assert.equal(projected[0].hasRelay, true);
  assert.equal(projected[0].activePopRegion, 'iad');
  assert.equal(projected[1].relayOnline, false);

  let testConnImpl = async () => ({ ok: true, installId: 'inst_merged' });
  let syncShouldFail = false;
  let cloudSyncShouldFail = false;

  const ctrl = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getDesktopApi: () => desktopApi,
    testConnection: (u, user, pass) => testConnImpl(u, user, pass),
    connect: async () => {
      connectCalls += 1;
    },
    disconnect: () => {},
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
      if (syncShouldFail) throw new Error('sync boom');
    },
    onSyncDirectToCloud: async () => {
      if (cloudSyncShouldFail) throw new Error('cloud direct boom');
      return { ok: true };
    },
    onSyncRoutesToCloud: async () => {
      if (cloudSyncShouldFail) throw new Error('cloud route boom');
      return { ok: true };
    },
    onRenameCloudInstance: async () => {
      if (cloudSyncShouldFail) throw new Error('cloud rename boom');
      return { ok: true };
    },
    render: () => {},
    t: (k) => k,
    bootLog: { warn: (m, meta) => warnings.push({ m, meta }) },
    showToast: () => {},
    runBusy: async (task) => task(),
  });

  // 1. Add gateway where first probe throws, second probe succeeds with installId -> creates gw_direct_1
  let probeAttempt = 0;
  testConnImpl = async () => {
    probeAttempt += 1;
    if (probeAttempt === 1) throw new Error('timeout');
    return { ok: true, installId: 'inst_merged' };
  };
  const addRes = await ctrl.actions.onAddGateway({
    id: 'gw_direct_1',
    name: 'Direct One',
    url: 'http://[invalid-url',
    username: 'u1',
    password: 'p1',
    endpoints: [
      { id: '', kind: 'weird', url: 'http://192.168.1.50:8080', label: 'LAN', priority: 'bad', enabled: true },
      { id: 'ep_dup', kind: 'lan', url: 'http://192.168.1.50:8080/', enabled: true },
      { id: 'ep_2', kind: 'public', url: 'not a valid url', enabled: true },
    ],
  });
  assert.equal(addRes.ok, true);

  // 2. Add another gateway with same discovered installId -> merges endpoints & exercises sync/cloud rejection catches
  testConnImpl = async () => ({ ok: true, installId: 'inst_merged' });
  syncShouldFail = true;
  cloudSyncShouldFail = true;
  const mergeRes = await ctrl.actions.onAddGateway({
    name: '',
    url: 'https://merged.example.com',
    username: 'u2',
    password: '',
    endpoints: [{ id: 'ep_3', kind: 'public', url: 'https://merged.example.com', enabled: true }],
  });
  assert.equal(mergeRes.ok, true);
  await new Promise((r) => setImmediate(r));
  assert.ok(warnings.some((w) => w.m === 'settings.addGateway.syncFailed'));
  assert.ok(warnings.some((w) => w.m === 'settings.addGateway.cloudSyncFailed'));

  // 3. Update gateway (both direct -> cloudDirectSyncFailed & relay_ -> cloudRouteSyncFailed + cloudRenameFailed)
  await ctrl.actions.onUpdateGateway('gw_direct_1', {
    name: 'Renamed Direct',
    url: 'https://updated.example.com',
    username: '',
    password: '',
    endpoints: [{ id: 'ep_disabled', kind: 'lan', url: 'http://10.0.0.1:8080', enabled: false }],
  });
  configs.push({
    id: 'relay_r9',
    name: 'Old Relay Name',
    url: 'relay://r9.relay.hermes.local',
    enabled: true,
    routeKind: 'relay',
    relay: { instanceId: 'r9', gwPubKey: 'b'.repeat(64) },
    endpoints: [{ id: 'ep_r', kind: 'lan', url: 'http://10.0.0.2:8080', enabled: true }],
  });
  await ctrl.actions.onUpdateGateway('relay_r9', {
    name: 'New Relay Name',
    url: 'https://ignored-for-relay.example.com',
    username: '',
    password: '',
    endpoints: [{ id: 'ep_r', kind: 'lan', url: 'http://10.0.0.2:8080', enabled: true }],
  });
  await new Promise((r) => setImmediate(r));
  assert.ok(warnings.some((w) => w.m === 'settings.updateGateway.syncFailed'));
  assert.ok(warnings.some((w) => w.m === 'settings.updateGateway.cloudRouteSyncFailed'));
  assert.ok(warnings.some((w) => w.m === 'settings.updateGateway.cloudRenameFailed'));
  assert.ok(warnings.some((w) => w.m === 'settings.updateGateway.cloudDirectSyncFailed'));

  // Reset failure flags
  syncShouldFail = false;
  cloudSyncShouldFail = false;

  // 4. Reauth with empty password clears credentialRef & clears cookie; remove relay gateway without purgeGateway
  await ctrl.actions.onReauthGateway('gw_direct_1', { username: '', password: '' });
  assert.ok(clearedCookies.length >= 1);
  await ctrl.actions.onRemoveGateway('relay_r9');

  // 5. Fallback paths when syncConfiguredGateways & connectGatewayInstance are absent
  const minimalCtrl = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getDesktopApi: () => desktopApi,
    testConnection: async () => ({ ok: false }),
    connect: async () => {
      connectCalls += 1;
    },
    disconnect: () => {},
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (task) => task(),
  });
  configs = [{ id: DEFAULT_CACHE_GATEWAY_ID, name: 'Solo', url: 'http://127.0.0.1:8080', enabled: false, routeKind: 'direct' }];
  await minimalCtrl.actions.onSetDefaultGateway(DEFAULT_CACHE_GATEWAY_ID);
  await minimalCtrl.actions.onToggleGatewayEnabled(DEFAULT_CACHE_GATEWAY_ID, true);
  await minimalCtrl.actions.onConnectGatewayInstance(DEFAULT_CACHE_GATEWAY_ID);
  await minimalCtrl.actions.onReauthGateway(DEFAULT_CACHE_GATEWAY_ID, { username: 'u', password: 'p' });
  assert.equal(connectCalls >= 3, true);

  // Also test connectGatewayInstance fallback on onReauthGateway
  let connInstCalls = 0;
  const instCtrl = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    connect: async () => {},
    disconnect: () => {},
    connectGatewayInstance: async () => {
      connInstCalls += 1;
      return true;
    },
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (task) => task(),
  });
  await instCtrl.actions.onReauthGateway(DEFAULT_CACHE_GATEWAY_ID, { username: 'u', password: 'p' });
  assert.equal(connInstCalls, 1);

  clearRuntimeGatewaySecrets();
});

test('settingsRelayActions branches: expired bindingCode, legacy match/merge, pushLocalDirectToCloud, and all action branches', async () => {
  clearRuntimeGatewaySecrets();
  let configs = [
    {
      id: DEFAULT_CACHE_GATEWAY_ID,
      name: 'LocalDirect',
      url: 'http://127.0.0.1:8080',
      enabled: true,
      routeKind: 'direct',
      installId: 'inst_match_1',
    },
    {
      id: 'direct_by_url',
      name: 'ByUrl',
      url: 'http://192.168.1.99:8080',
      enabled: true,
      routeKind: 'direct',
    },
    {
      id: 'direct_to_push',
      name: 'ToPush',
      url: 'http://10.20.30.40:8080',
      enabled: true,
      routeKind: 'lan',
    },
  ];
  const state = makeBaseAppState({
    lang: 'zh',
    gatewayUrl: 'http://127.0.0.1:8080',
    password: 'legacy-secret-password',
    settingsGatewayId: 'relay_inst_stale',
  });

  let relayBridgeMode = 'full';
  const storedSecrets = new Map();
  const baseStatus = (instances, extra = {}) => ({
    loggedIn: true,
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    user: { userId: 'u1', email: 'u@x.com', displayName: 'U', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
    deviceId: 'dev_1',
    clientPubKeyHex: 'c'.repeat(64),
    instances,
    usage: { monthlyBytes: 10, limitBytes: 100 },
    devices: [{ deviceId: 'dev_1', instanceId: 'inst_1', label: 'Win', revokedAtMs: null, clientPubKeyHex: 'c'.repeat(64) }],
    ...extra,
  });

  let mockApi = {
    setGatewaySecret: async (k, v) => {
      storedSecrets.set(k, v);
      return true;
    },
    getGatewaySecret: async (k) => storedSecrets.get(k) ?? null,
    relayGetAccountStatus: async () =>
      baseStatus([
        {
          instanceId: 'inst_1',
          installId: 'inst_match_1',
          hostname: 'host-1',
          displayName: 'Host One',
          gwPubKeyHex: 'a'.repeat(64),
          keyEpoch: 2,
          hasRelay: true,
          endpoints: [{ id: 'ep1', kind: 'public', url: 'https://gw.example.com', enabled: true }],
          routePolicy: 'auto',
          activePopId: 'pop1',
          activePopRegion: 'iad',
          activePopHealthy: true,
          online: true,
          lastSeenMs: 123,
          devices: [{ deviceId: 'dev_1', instanceId: 'inst_1', label: 'Win', revokedAtMs: null, clientPubKeyHex: 'c'.repeat(64) }],
        },
        {
          instanceId: 'inst_2',
          hostname: 'host-2',
          gwPubKeyHex: '',
          hasRelay: false,
          endpoints: [{ id: 'ep2', kind: 'lan', url: 'http://192.168.1.99:8080', enabled: true }],
          activePopId: '',
          activePopRegion: '',
          activePopHealthy: false,
        },
      ]),
    relayLogin: async () => ({
      ok: true,
      status: await mockApi.relayGetAccountStatus(),
    }),
    relayRequestOtp: async () => ({ ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: 'tag1' }),
    relayVerifyOtp: async () => ({ ok: true, status: await mockApi.relayGetAccountStatus() }),
    relayCreatePreAuthKey: async () => ({ ok: true, preAuthKey: 'pak_1', expiresAtMs: Date.now() - 10 }), // already expired!
    relayRenameInstance: async () => ({ ok: true, status: await mockApi.relayGetAccountStatus() }),
    relayUpdateInstanceRoutes: async () => ({ ok: true, status: await mockApi.relayGetAccountStatus() }),
    relayUpsertDirectInstance: async (input) => ({
      ok: true,
      instanceId: 'inst_pushed',
      status: baseStatus([
        ...(await mockApi.relayGetAccountStatus()).instances,
        {
          instanceId: 'inst_pushed',
          installId: input.installId,
          hostname: 'pushed',
          gwPubKeyHex: '',
          hasRelay: false,
          endpoints: input.endpoints,
          activePopId: '',
          activePopRegion: '',
          activePopHealthy: false,
        },
      ]),
    }),
    relayUnbindInstance: async () => ({ ok: true }),
    relayRevokeDevice: async () => ({ ok: true }),
    relayRefreshInstances: async () => {
      throw new Error('refresh failed');
    },
    relayConnectInstance: async () => ({ ok: true, gatewayUrl: 'http://127.0.0.1:42000', popId: 'p1', regionId: 'iad' }),
    relayDisconnectInstance: async () => {},
    relayLogout: async () => {},
  };

  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => (relayBridgeMode === 'none' ? undefined : mockApi),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async () => {},
    connect: async () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  // Upsert before sign-in -> rejected
  const preSignIn = await ctrl.upsertDirectToCloud({ installId: 'x', endpoints: [] });
  assert.equal(preSignIn.ok, false);

  // Login -> runs pushLocalDirectToCloud (pushes direct_to_push) + syncCloudInstancesToGateways (merges installId & url + migrates legacy password!)
  const loginRes = await ctrl.actions.onRelayLogin({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u@x.com', password: 'pw' });
  assert.equal(loginRes.ok, true);
  assert.ok(configs.some((c) => c.id === 'relay_inst_1' && c.credentialRef));
  assert.ok(configs.some((c) => c.id === 'relay_inst_2'));

  // Upsert direct after sign-in -> ok
  const postSignIn = await ctrl.upsertDirectToCloud({
    installId: 'inst_pushed',
    hostname: 'h',
    displayName: 'D',
    endpoints: [{ id: 'e', kind: 'lan', url: 'http://10.20.30.40:8080', enabled: true }],
    routePolicy: 'auto',
  });
  assert.equal(postSignIn.ok, true);

  // Binding code already expired -> cleared by getActiveBindingCode & getSnapshot
  await ctrl.actions.onRelayCreateBindingCode(60);
  assert.equal(ctrl.getSnapshot().bindingCode, null);

  // OTP request/verify, rename, update routes, unbind (without res.status -> calls refreshStatus), revokeDevice (with & without relayGetAccountStatus)
  const otpRes = await ctrl.actions.onRelayRequestOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u@x.com' });
  assert.equal(otpRes.ok, true);
  assert.equal(otpRes.requestTag, 'tag1');
  await ctrl.actions.onRelayVerifyOtp({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'u@x.com', code: '123456' });
  await ctrl.actions.onRelayRenameInstance('inst_1', 'New Host');
  await ctrl.actions.onRelayUpdateInstanceRoutes('inst_1', [], 'auto');

  state.settingsGatewayId = 'relay_inst_1';
  await ctrl.actions.onRelayUnbindInstance('inst_1');
  await ctrl.actions.onRelayRevokeDevice('dev_1');
  await ctrl.actions.onRelayRefreshInstances(); // triggers catch error
  assert.equal(ctrl.getSnapshot().error, 'refresh failed');

  // Connect instance when settingsGatewayId !== entryId and >1 configs
  await ctrl.actions.onRelayConnectInstance('inst_2');

  // Error responses for all actions + missing bridge
  mockApi = {
    ...mockApi,
    relayRequestOtp: async () => ({ ok: false, retryAfterSec: 30 }),
    relayCreatePreAuthKey: async () => ({ ok: false }),
    relayRenameInstance: async () => ({ ok: false }),
    relayUpdateInstanceRoutes: async () => ({ ok: false }),
    relayUpsertDirectInstance: async () => ({ ok: false }),
    relayUnbindInstance: async () => ({ ok: false }),
    relayRevokeDevice: async () => ({ ok: false }),
    relayConnectInstance: async () => ({ ok: false }),
  };
  assert.equal((await ctrl.actions.onRelayRequestOtp({ controlPlaneUrl: 'x', email: 'a' })).retryAfterSec, 30);
  assert.equal((await ctrl.actions.onRelayCreateBindingCode()).ok, false);
  assert.equal((await ctrl.actions.onRelayRenameInstance('inst_1', 'x')).ok, false);
  assert.equal((await ctrl.actions.onRelayUpdateInstanceRoutes('inst_1', [])).ok, false);
  assert.equal((await ctrl.upsertDirectToCloud({ installId: 'x', endpoints: [] })).ok, false);
  assert.equal((await ctrl.actions.onRelayUnbindInstance('inst_1')).ok, false);
  assert.equal((await ctrl.actions.onRelayRevokeDevice('dev_1')).ok, false);
  assert.equal((await ctrl.actions.onRelayConnectInstance('inst_2')).ok, false);

  relayBridgeMode = 'none';
  assert.equal((await ctrl.actions.onRelayLogin({ controlPlaneUrl: '', email: '', password: '' })).ok, false);
  assert.equal((await ctrl.actions.onRelayRequestOtp({ controlPlaneUrl: '', email: '' })).ok, false);
  assert.equal((await ctrl.actions.onRelayVerifyOtp({ controlPlaneUrl: '', email: '', code: '' })).ok, false);
  assert.equal((await ctrl.actions.onRelayCreateBindingCode()).ok, false);
  assert.equal((await ctrl.actions.onRelayRenameInstance('x', null)).ok, false);
  assert.equal((await ctrl.actions.onRelayUpdateInstanceRoutes('x', [])).ok, false);
  assert.equal((await ctrl.upsertDirectToCloud({ installId: 'x', endpoints: [] })).ok, false);
  assert.equal((await ctrl.actions.onRelayUnbindInstance('x')).ok, false);
  assert.equal((await ctrl.actions.onRelayRevokeDevice('x')).ok, false);
  assert.equal((await ctrl.actions.onRelayConnectInstance('x')).ok, false);

  clearRuntimeGatewaySecrets();
});

test('desktopCacheBridge branches: time formatting, toolCall statuses, multi-gateway avatar/session/agent buckets & lazy migration', async () => {
  assert.equal(formatSessionTime(0), '');
  assert.equal(normalizeAvatarCacheKey('BotAlpha'), 'botalpha');

  const viewModel = toMessageViewModel({
    gatewayId: ROOM_CACHE_GATEWAY_ID,
    profile: '',
    channel: 'room',
    channelId: 'r1',
    orderKey: 1,
    role: 'assistant',
    text: 'hello',
    timestamp: 1_750_000_000_000,
    status: 'complete',
    displayKind: 'unknown_kind',
    toolCalls: [
      { toolId: 't1', name: 'a', status: 'done', imagePath: '/a.png' },
      { toolId: 't2', name: 'b', status: 'error', inlineDiff: { before: 'a', after: 'b' } },
      { toolId: 't3', name: 'c', status: 'running' },
    ],
  });
  assert.equal(viewModel.gatewayId, undefined);
  assert.equal(viewModel.toolCalls?.[0].status, 'completed');
  assert.equal(viewModel.toolCalls?.[1].status, 'failed');
  assert.equal(viewModel.toolCalls?.[2].status, 'running');

  const cachedMsg = toCachedMessage(viewModel, {
    gatewayId: 'gw_1',
    profile: 'default',
    channel: 'session',
    channelId: 's1',
  });
  assert.equal(cachedMsg?.toolCalls?.[0].status, 'done');
  assert.equal(cachedMsg?.toolCalls?.[1].status, 'error');
  assert.equal(cachedMsg?.toolCalls?.[2].status, 'running');

  const cacheCalls = { writeSessions: [], writeAgents: [], writeAvatars: [], clearedLegacy: 0 };
  const fakeCacheService = {
    readSessions: async (gwId) => {
      if (!gwId) {
        return [
          { id: 'leg_s', gatewayId: '', profile: 'default', kind: 'session', title: 'Legacy S', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false },
          { id: 'leg_g', gatewayId: ROOM_CACHE_GATEWAY_ID, profile: '', kind: 'group', title: 'Legacy G', timestamp: 1, isArchived: false, hidden: false, pinned: false, unread: false },
        ];
      }
      return [];
    },
    writeSessions: async (rows, gwId) => {
      cacheCalls.writeSessions.push({ gwId, rows });
    },
    readAgents: async (gwId) => {
      if (!gwId) {
        return [{ name: 'leg_a', displayName: 'Leg A', description: '', model: '', hasAvatar: false, lastSessionLastActive: 1 }];
      }
      return [];
    },
    writeAgents: async (rows, gwId) => {
      cacheCalls.writeAgents.push({ gwId, rows });
    },
    readAvatars: async (gwId) => {
      if (!gwId) {
        return { 'gw_1:bot1': 'data:1', 'gw_disallowed:bot2': 'data:2', plainbot: 'data:3', emptyval: '' };
      }
      if (gwId === 'gw_1') {
        return { 'gw_1:b1': 'v1', 'gw_other:b2': 'v2', b3: 'v3', bad: '' };
      }
      return {};
    },
    writeAvatars: async (obj, gwId) => {
      cacheCalls.writeAvatars.push({ gwId, obj });
    },
    clearLegacyUnscopedIndexes: async () => {
      cacheCalls.clearedLegacy += 1;
    },
  };

  // Empty gatewayIds with hasConfiguredGateways: true vs false
  persistMultiGatewaySessionsToCache([], fakeCacheService, 'default', undefined, [], 0, { hasConfiguredGateways: true });
  persistMultiGatewaySessionsToCache([], fakeCacheService, 'default', undefined, [], 0, { hasConfiguredGateways: false });
  persistMultiGatewayAgentsToCache([], fakeCacheService, [], 0, { hasConfiguredGateways: true });
  persistMultiGatewayAgentsToCache([], fakeCacheService, [], 0, { hasConfiguredGateways: false });

  // Avatar storage hydration & merge edge cases
  const avTarget = new Map();
  hydrateAvatarCacheFromStorage(avTarget, 'k', ['gw_1'], {
    hasConfiguredGateways: true,
    storage: {
      getItem: () => JSON.stringify({ 'gw_1:bot': 'u1', 'gw_bad:bot': 'u2', plain: 'u3', empty: '' }),
    },
  });
  assert.equal(avTarget.size, 1);
  hydrateAvatarCacheFromStorage(avTarget, 'k', ['gw_1'], {
    storage: { getItem: () => '["array"]' },
  });
  hydrateAvatarCacheFromStorage(avTarget, 'k', ['gw_1'], {
    storage: {
      getItem: () => {
        throw new Error('denied');
      },
    },
  });
  mergeAvatarsIntoCache(avTarget, undefined);
  mergeAvatarsIntoCache(avTarget, { plain: 'v', 'gw_1:ok': 'v2', bad: '' }, { hasConfiguredGateways: true });
  assert.equal(avTarget.get('gw_1:ok'), 'v2');

  // persistMultiGatewayAvatarsToCache (both hasConfiguredGateways: true and false, throwing setItem)
  const throwingStore = {
    setItem: () => {
      throw new Error('quota');
    },
  };
  persistMultiGatewayAvatarsToCache(
    new Map([
      ['gw_1:bot', 'd1'],
      ['gw_unused:bot', 'd2'],
      ['unscoped', 'd3'],
      ['empty', ''],
    ]),
    fakeCacheService,
    'k',
    ['gw_1'],
    { hasConfiguredGateways: true, storage: throwingStore },
  );
  persistMultiGatewayAvatarsToCache(
    new Map([
      ['gw_1:bot', 'd1'],
      ['empty', ''],
    ]),
    fakeCacheService,
    'k',
    [],
    { hasConfiguredGateways: false, storage: throwingStore },
  );

  // restoreMultiGatewayCacheSnapshot branches
  assert.deepEqual(
    await restoreMultiGatewayCacheSnapshot(fakeCacheService, [], undefined, { hasConfiguredGateways: true }),
    { sessions: [], agents: [], avatars: {} },
  );
  const singleSnap = await restoreMultiGatewayCacheSnapshot(fakeCacheService, [], undefined, { hasConfiguredGateways: false });
  assert.equal(singleSnap.sessions.length, 2);

  const migratedSnap = await restoreMultiGatewayCacheSnapshot(fakeCacheService, ['gw_1']);
  assert.equal(migratedSnap.sessions.length, 2);
  assert.equal(migratedSnap.agents.length, 1);
  assert.equal(migratedSnap.avatars['gw_1:b3'], 'v3');
  assert.equal(migratedSnap.avatars['gw_1:plainbot'], 'data:3');
  assert.equal(cacheCalls.clearedLegacy, 1);
});

test('onAddGateway: single direct gateway merging 2nd endpoint syncs pool without page reload', async () => {
  clearRuntimeGatewaySecrets();
  let configs = [];
  const state = makeBaseAppState({ gatewayUrl: '' });
  const syncCalls = [];

  const ctrl = createSettingsGatewayController({
    getState: () => state,
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    getDesktopApi: () => ({
      getGatewaySecret: async () => null,
      setGatewaySecret: async () => true,
      deleteGatewaySecret: async () => true,
    }),
    testConnection: async () => ({ ok: true, installId: 'inst_single_merge' }),
    connect: async () => {},
    disconnect: () => {},
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
    },
    render: () => {},
    t: (k) => k,
    bootLog: { warn: () => {} },
    showToast: () => {},
    runBusy: async (task) => task(),
  });

  const res1 = await ctrl.actions.onAddGateway({
    name: 'PrimaryLAN',
    url: 'http://127.0.0.1:19001',
    username: 'u',
    password: 'p',
    profileName: 'default',
  });
  assert.equal(res1.ok, true);
  assert.equal(configs.length, 1);
  assert.equal(syncCalls.length, 1, '1st single direct endpoint also syncs GatewayConnectionPool');

  const res2 = await ctrl.actions.onAddGateway({
    name: 'BackupLAN',
    url: 'http://127.0.0.1:19002',
    username: 'u',
    password: 'p',
    profileName: 'default',
  });
  assert.equal(res2.ok, true);
  assert.equal(configs.length, 1, 'same installId merges into 1 gateway config');
  assert.equal(configs[0].endpoints.length, 2, 'merged config holds both direct endpoints');
  assert.equal(syncCalls.length, 2, 'merging 2nd endpoint on single gateway syncs GatewayConnectionPool');
  assert.deepEqual(syncCalls[1].connectIds, [configs[0].id]);
  assert.equal(syncCalls[1].configs[0].endpoints.length, 2);
});

test('settingsRelayActions: refreshStatus does not false-trigger hasStaleCloud on relay_ prefixed configs and coalesces concurrent loads', async () => {
  let statusCalls = 0;
  let syncCalls = 0;
  let resolveStatus;
  let configs = [
    {
      id: 'relay_inst_1',
      name: 'Relay One',
      url: 'https://inst_1.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_1', gwPubKey: 'a'.repeat(64) },
    },
  ];
  const state = {
    gatewayUrl: '',
    username: '',
    password: '',
    profileName: 'default',
    lang: 'en',
    settingsGatewayId: 'relay_inst_1',
    settingsProfiles: { status: 'idle' },
  };
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayGetAccountStatus: () => {
        statusCalls += 1;
        return new Promise((r) => {
          resolveStatus = r;
        });
      },
    }),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async () => {
      syncCalls += 1;
    },
    connect: async () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  // Concurrent ensureLoaded(true) calls coalesce onto one relayGetAccountStatus call
  const p1 = ctrl.ensureLoaded(true);
  const p2 = ctrl.ensureLoaded(true);
  assert.equal(statusCalls, 1);
  resolveStatus({
    loggedIn: true,
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    deviceId: 'dev_1',
    clientPubKeyHex: 'b'.repeat(64),
    instances: [
      {
        instanceId: 'inst_1',
        hostname: 'relay-1',
        gwPubKeyHex: 'a'.repeat(64),
        online: true,
        activePopHealthy: true,
        devices: [],
      },
    ],
    devices: [],
  });
  await Promise.all([p1, p2]);
  assert.equal(syncCalls, 0, 'matching relay_inst_1 must not falsely trigger hasStaleCloud sync');

  // Subsequent non-forced ensureLoaded(false) stays cached
  await ctrl.ensureLoaded(false);
  assert.equal(statusCalls, 1);
  assert.equal(syncCalls, 0);
});

test('Unit 4 regression: N=1->N=0 cleanup clears legacy keys across onRemoveGateway, onRelayLogout & onRelayUnbindInstance', async () => {
  const savedLsDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const lsMap = new Map([
    ['hermes_flux_gateway_url', 'http://127.0.0.1:19001'],
    ['hermes_aura_gateway_url', 'http://127.0.0.1:19001'],
    ['hermes_flux_username', 'u1'],
    ['hermes_aura_username', 'u1'],
    ['hermes_flux_profile', 'p1'],
    ['hermes_aura_profile', 'p1'],
  ]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (lsMap.has(k) ? lsMap.get(k) : null),
      setItem: (k, v) => { lsMap.set(k, String(v)); },
      removeItem: (k) => { lsMap.delete(k); },
    },
  });
  try {
    const { createSettingsRelayController } = await import('../../dist/renderer/services/settingsRelayActions.mjs');
    const syncCalls = [];
    let configs = [{
      id: 'relay_inst_solo',
      name: 'Solo',
      url: 'https://inst_solo.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_solo', gwPubKey: 'a'.repeat(64) },
    }];
    const state = makeBaseAppState({
      gatewayUrl: 'https://inst_solo.relay.hermes.internal',
      gatewayCount: 1,
      connectionPhase: 'connected',
      gatewayConnected: true,
    });
    const relayCtrl = createSettingsRelayController({
      getState: () => state,
      getDesktopApi: () => ({
        relayLogout: async () => {},
        relayDisconnectInstance: async () => {},
        relayUnbindInstance: async () => ({ ok: true, status: { loggedIn: false, controlPlaneUrl: '', instances: [], devices: [] } }),
        deleteGatewaySecret: async () => true,
        clearGatewayCookie: async () => {},
      }),
      getGatewayConfigs: () => configs,
      saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
      syncConfiguredGateways: async (o) => syncCalls.push(o),
      connect: async () => {},
      render: () => {},
      bootLog: { warn: () => {} },
      showToast: () => {},
      t: (k) => k,
    });
    await relayCtrl.actions.onRelayLogout();
    assert.equal(configs.length, 0);
    assert.deepEqual(syncCalls.at(-1), { configs: [], disconnectIds: ['relay_inst_solo'] });
    assert.equal(state.connectionPhase, 'unconfigured');
    assert.equal(state.gatewayCount, 0);
    assert.equal(lsMap.has('hermes_flux_gateway_url'), false);
    assert.equal(lsMap.has('hermes_aura_gateway_url'), false);

    // onRelayUnbindInstance N=1 -> N=0
    configs = [{
      id: 'relay_inst_unbind',
      name: 'UnbindSolo',
      url: 'https://inst_unbind.relay.hermes.internal',
      enabled: true,
      routeKind: 'relay',
      relay: { instanceId: 'inst_unbind', gwPubKey: 'b'.repeat(64) },
    }];
    state.gatewayCount = 1;
    state.connectionPhase = 'connected';
    lsMap.set('hermes_flux_gateway_url', 'https://inst_unbind.relay.hermes.internal');
    await relayCtrl.actions.onRelayUnbindInstance('inst_unbind');
    assert.equal(configs.length, 0);
    assert.deepEqual(syncCalls.at(-1), { configs: [], disconnectIds: ['relay_inst_unbind'] });
    assert.equal(state.connectionPhase, 'unconfigured');
    assert.equal(lsMap.has('hermes_flux_gateway_url'), false);
  } finally {
    if (savedLsDesc) Object.defineProperty(globalThis, 'localStorage', savedLsDesc);
    else delete globalThis.localStorage;
  }
});

test('TC-RLY-U-09: onRelayReauthorizeDevice applies signed-out status on SESSION_DEVICE_MISMATCH and buildSettingsGatewayItems carries legacy connectionReason', async () => {
  const { createSettingsRelayController } = await import('../../dist/renderer/services/settingsRelayActions.mjs');
  let renders = 0;
  let syncCalls = 0;
  const state = makeBaseAppState({
    connectionAuthError: true,
    connectionReason: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT',
  });
  const legacyItems = buildSettingsGatewayItems({
    configs: [
      {
        id: 'relay_inst_legacy',
        name: 'LegacyRelay',
        url: 'https://inst_legacy.relay.hermes.internal',
        enabled: true,
        routeKind: 'relay',
        relay: { instanceId: 'inst_legacy', gwPubKey: '11'.repeat(32) },
      },
    ],
    state,
  });
  assert.equal(legacyItems[0]?.status, 'auth_error');
  assert.equal(legacyItems[0]?.error, 'CONNECT_FAILED: UNAUTHORIZED_CLIENT');

  const routeMismatchLegacy = buildSettingsGatewayItems({
    configs: [
      {
        id: 'gw_route_mismatch',
        name: 'RouteMismatch',
        url: 'http://127.0.0.1:9119',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'relay-only',
      },
    ],
    state: makeBaseAppState({
      connectionAuthError: true,
      connectionReason: 'No eligible route candidates for current route policy',
    }),
  });
  assert.equal(routeMismatchLegacy[0]?.status, 'offline');

  const routeMismatchSlot = buildSettingsGatewayItems({
    configs: [
      {
        id: 'gw_slot_mismatch',
        name: 'SlotMismatch',
        url: 'http://127.0.0.1:9119',
        enabled: true,
        routeKind: 'direct',
        routePolicy: 'relay-only',
      },
      {
        id: 'gw_slot_auth_fail',
        name: 'SlotAuthFail',
        url: 'http://127.0.0.1:9220',
        enabled: true,
        routeKind: 'direct',
      },
    ],
    state: makeBaseAppState({}),
    health: {
      status: 'offline',
      onlineCount: 0,
      totalCount: 2,
      slots: [
        {
          gatewayId: 'gw_slot_mismatch',
          connected: false,
          authError: true,
          status: 'offline',
          reason: 'No eligible route candidates for current route policy',
          reconnectAttempt: 0,
        },
        {
          gatewayId: 'gw_slot_auth_fail',
          connected: false,
          authError: true,
          status: 'offline',
          reason: '401 Unauthorized',
          reconnectAttempt: 0,
        },
      ],
    },
  });
  assert.equal(routeMismatchSlot[0]?.status, 'offline');
  assert.equal(routeMismatchSlot[1]?.status, 'auth_error');

  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayReauthorizeDevice: async () => ({
        ok: false,
        error: 'HTTP 403: SESSION_DEVICE_MISMATCH',
        status: {
          loggedIn: false,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          deviceId: 'cc'.repeat(12),
          clientPubKeyHex: '66'.repeat(32),
          instances: [],
          devices: [],
        },
      }),
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    syncConfiguredGateways: async () => {
      syncCalls += 1;
    },
    connect: async () => {},
    render: () => {
      renders += 1;
    },
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  const res = await ctrl.actions.onRelayReauthorizeDevice();
  assert.equal(res.ok, false);
  assert.equal(syncCalls, 0);
  const snap = ctrl.getSnapshot();
  assert.equal(snap.status, 'signed_out');
  assert.equal(snap.deviceId, 'cc'.repeat(12));
  assert.match(snap.error || '', /SESSION_DEVICE_MISMATCH/);
  const signedOutPayload = {
    ok: false,
    error: 'HTTP 401: Unauthorized',
    status: {
      loggedIn: false,
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      deviceId: 'cc'.repeat(12),
      clientPubKeyHex: '66'.repeat(32),
      instances: [],
      devices: [],
    },
  };
  const mutCtrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayRenameInstance: async () => signedOutPayload,
      relayUpdateInstanceRoutes: async () => signedOutPayload,
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    syncConfiguredGateways: async () => {},
    connect: async () => {},
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });
  const rnRes = await mutCtrl.actions.onRelayRenameInstance('inst_x', 'NewName');
  assert.equal(rnRes.ok, false);
  assert.equal(mutCtrl.getSnapshot().status, 'signed_out');
  const rtRes = await mutCtrl.actions.onRelayUpdateInstanceRoutes('inst_x', [], 'auto');
  assert.equal(rtRes.ok, false);
  assert.equal(mutCtrl.getSnapshot().status, 'signed_out');

  assert.ok(renders >= 2);
});

test('pairing code from a closed guide cannot replace the newest code', async()=>{
  const requests=[];
  const controller=createSettingsRelayController({
    render(){}, t:key=>key,
    getDesktopApi:()=>({relayCreatePreAuthKey:()=>new Promise(resolve=>requests.push(resolve))}),
  });
  const first=controller.actions.onRelayCreateBindingCode(300);
  const next=controller.actions.onRelayCreateBindingCode(300);
  requests[1]({ok:true,preAuthKey:'demo-current',ttlSec:300});
  assert.equal((await next).ok,true);
  requests[0]({ok:true,preAuthKey:'demo-stale',ttlSec:300});
  assert.equal((await first).ok,false);
  assert.equal(controller.getSnapshot().bindingCode.preAuthKey,'demo-current');
});

test('post-auth pushLocalDirectToCloud migrates IDs, remaps settingsGatewayId, and reconnects only enabled gateways', async () => {
  let configs = [
    {
      id: 'gw_local_1',
      name: 'LocalEnabled',
      url: 'http://127.0.0.1:9119',
      enabled: true,
      routeKind: 'direct',
    },
    {
      id: 'gw_local_disabled',
      name: 'LocalDisabled',
      url: 'http://127.0.0.1:9220',
      enabled: false,
      routeKind: 'direct',
    },
  ];
  const state = makeBaseAppState({
    lang: 'zh',
    settingsGatewayId: 'gw_local_1',
  });
  const syncCalls = [];
  const cloudInstances = [];
  const makeStatus = (instances) => ({
    loggedIn: true,
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    user: { userId: 'u_mig', email: 'mig@x.com', displayName: 'M', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
    deviceId: 'dev_mig',
    clientPubKeyHex: 'd'.repeat(64),
    instances,
    devices: [],
  });
  let pushedCount = 0;
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayLogin: async () => ({ ok: true, status: makeStatus([]) }),
      relayUpsertDirectInstance: async (input) => {
        pushedCount += 1;
        const instId = pushedCount === 1 ? 'inst_pushed' : 'inst_disabled';
        cloudInstances.push({
          instanceId: instId,
          installId: input.installId,
          hostname: input.displayName || instId,
          displayName: input.displayName,
          gwPubKeyHex: '',
          hasRelay: false,
          endpoints: input.endpoints,
          routePolicy: input.routePolicy,
          online: false,
          activePopId: '',
          activePopRegion: '',
          activePopHealthy: false,
        });
        return { ok: true, instanceId: instId, status: makeStatus([...cloudInstances]) };
      },
    }),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      return { ok: true };
    },
    syncConfiguredGateways: async (opts) => {
      syncCalls.push(opts);
    },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  const res = await ctrl.actions.onRelayLogin({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    email: 'mig@x.com',
    password: 'pw',
  });
  assert.equal(res.ok, true);
  // Flush post-auth background sync microtasks/timers
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(state.settingsGatewayId, 'relay_inst_pushed');
  assert.equal(syncCalls.length, 1);
  const synced = syncCalls[0];
  assert.ok(synced.configs.some((c) => c.id === 'relay_inst_pushed'));
  assert.ok(synced.configs.some((c) => c.id === 'relay_inst_disabled' && c.enabled === false));
  assert.deepEqual(synced.connectIds, ['relay_inst_pushed']);
});

test('syncInstanceRoutesToCloud with reconnect=false does not trigger secondary reconnectInstanceId disconnect', async () => {
  const syncCalls = [];
  const state = { gatewayUrl: '', username: '', profileName: 'default', settingsGatewayId: 'relay_inst_r' };
  let configs = [{
    id: 'relay_inst_r',
    name: 'Box',
    url: 'https://inst_r.relay.hermes.internal',
    enabled: true,
    routeKind: 'relay',
    routePolicy: 'auto',
    relay: { instanceId: 'inst_r', gwPubKey: '11'.repeat(32) },
  }];
  const ctrl = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayUpdateInstanceRoutes: async (input) => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          deviceId: 'dev_r',
          clientPubKeyHex: '22'.repeat(32),
          instances: [{
            instanceId: 'inst_r',
            hostname: 'box',
            displayName: 'Box',
            gwPubKeyHex: '11'.repeat(32),
            keyEpoch: 1,
            routePolicy: input.routePolicy,
            endpoints: input.endpoints,
            online: true,
            activePopId: 'pop-cn-1',
            activePopRegion: 'cn-east',
            activePopHealthy: true,
          }],
          devices: [],
        },
      }),
    }),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => { configs = [...next]; return { ok: true }; },
    syncConfiguredGateways: async (opts) => { syncCalls.push(opts); },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  assert.equal(typeof ctrl.syncInstanceRoutesToCloud, 'function');
  const res = await ctrl.syncInstanceRoutesToCloud('inst_r', [], 'relay-only', { reconnect: false });
  assert.equal(res.ok, true);
  assert.equal(
    syncCalls.some((call) => Array.isArray(call?.connectIds) && call.connectIds.length > 0),
    false,
    'reconnect=false must NOT trigger a second connectIds reconnect collision',
  );
});
