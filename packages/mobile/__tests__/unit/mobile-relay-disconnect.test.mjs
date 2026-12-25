import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRelayAccountStatusFromOverview,
  RelayAccountError,
} from '@hermes-flux/core';
import {
  createMobileRelayAccountService,
  createMobileRelayBridge,
  createMobileRelayRuntime,
} from '../../dist/capacitor-bridge.mjs';

const GW_PUB = 'a'.repeat(64);
const QUOTA_ERROR_INFO = {
  limit: 3,
  current: 3,
  activeSessions: [
    { deviceId: 'dev_old', label: 'MacBook-Old', platform: 'macos', lastSeenMs: 1_000 },
    { deviceId: 'dev_mid', label: 'Pixel-8', platform: 'android', lastSeenMs: 2_000 },
    { deviceId: 'dev_new', label: 'Win-Work', platform: 'windows', lastSeenMs: 3_000 },
  ],
};

function createMemorySecretStore() {
  const map = new Map();
  return {
    map,
    async getSecret(k) {
      return map.has(k) ? map.get(k) : null;
    },
    async setSecret(k, v) {
      map.set(k, v);
      return true;
    },
    async deleteSecret(k) {
      return map.delete(k);
    },
  };
}

function createMemoryFilesystem() {
  const files = new Map();
  return {
    files,
    async readFile({ path }) {
      if (!files.has(path)) throw new Error(`ENOENT: ${path}`);
      return { data: files.get(path) };
    },
    async writeFile({ path, data }) {
      files.set(path, data);
      return { uri: `file://${path}` };
    },
  };
}

test('buildRelayAccountStatusFromOverview maps activeClientSessions and quotaPolicy.max_clients and omits invalid values', () => {
  const baseIdentity = { deviceId: 'self', privKeyHex: '1'.repeat(64), pubKeyHex: '2'.repeat(64) };
  const baseUser = {
    userId: 'u1',
    email: 'u@test.com',
    displayName: 'U',
    policyId: 'free',
    disabled: false,
    hasPassword: true,
    createdAtMs: 1,
  };

  const withQuota = buildRelayAccountStatusFromOverview({
    controlPlaneUrl: 'https://broker.hermesflux.com',
    identity: baseIdentity,
    overview: {
      ok: true,
      user: baseUser,
      quotaPolicy: { max_clients: 3 },
      instances: [],
      devices: [],
      activeClientSessions: [
        { deviceId: 'dev_1', label: 'Mac', platform: 'macos', lastSeenMs: 10 },
        { deviceId: '   ', label: 'Blank', platform: null, lastSeenMs: null },
        { deviceId: 'dev_2', label: 'iPhone', platform: 'ios', lastSeenMs: 20 },
      ],
    },
  });
  assert.deepEqual(withQuota.onlineRelayDeviceIds, ['dev_1', 'dev_2']);
  assert.equal(withQuota.maxRelayClients, 3);

  const withoutQuota = buildRelayAccountStatusFromOverview({
    controlPlaneUrl: 'https://broker.hermesflux.com',
    identity: baseIdentity,
    overview: {
      ok: true,
      user: baseUser,
      quotaPolicy: { max_clients: 0 },
      instances: [],
      devices: [],
    },
  });
  assert.equal(withoutQuota.onlineRelayDeviceIds, undefined);
  assert.equal(withoutQuota.maxRelayClients, undefined);
});

test('mobileRelayAccountService handles quotaLimit enrichment, disconnectSession branches, and runtime bridgeMethods', async () => {
  const secretStore = createMemorySecretStore();
  let assignBehavior = () => {
    throw new RelayAccountError('QUOTA_MAX_CLIENTS', 403, 'QUOTA_MAX_CLIENTS', {
      error: 'QUOTA_MAX_CLIENTS',
      limit: 3,
      current: 3,
      activeSessions: QUOTA_ERROR_INFO.activeSessions,
    });
  };
  let disconnectBehavior = async () => ({ ok: true, deviceId: 'dev_old', disconnectedCount: 0 });
  const receivedAssignArgs = [];

  const accountClient = {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_m1',
        expiresAtMs: Date.now() + 60_000,
        user: { userId: 'u1', email: 'm@test.com', displayName: 'M', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      };
    },
    async getMe() {
      return {
        ok: true,
        user: { userId: 'u1', email: 'm@test.com', displayName: 'M', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: { max_clients: 3 },
        instances: [
          { instanceId: 'inst_m', hostname: 'mh', gwPubKeyHex: GW_PUB, keyEpoch: 1, activePopId: 'pop-1', standbyPopId: null, activePopRegion: 'us', activePopHealthy: true, devices: [] },
        ],
        devices: [],
      };
    },
    async authorizeDevice() {
      return { ok: true, device: { deviceId: 'self', userId: 'u1', instanceId: 'inst_m', clientPubKeyHex: 'b'.repeat(64), label: 'self', revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket(input) {
      receivedAssignArgs.push(input);
      return assignBehavior();
    },
    async disconnectUserSession(input) {
      return disconnectBehavior(input);
    },
    async logout() {
      return { ok: true };
    },
  };

  const bridge = createMobileRelayBridge();
  const origRegister = bridge.registerSession.bind(bridge);
  bridge.registerSession = (cfg) => {
    const fake = { connect: async () => {}, isConnected: () => true, dispose: () => {} };
    void origRegister;
    void cfg;
    return fake;
  };

  const svc = createMobileRelayAccountService({
    relayBridge: bridge,
    secretStore,
    accountClient,
    deviceLabel: 'Pixel-Test',
    platform: 'android',
  });

  // Validation & signed-out guards
  assert.equal((await svc.disconnectSession({ deviceId: '' })).status, 400);
  assert.equal((await svc.disconnectSession({ deviceId: 'dev_old' })).status, 401);

  await svc.login({ email: 'm@test.com', password: 'pw' });

  // connectInstance returns quotaLimit & enriches getStatus()
  const qRes = await svc.connectInstance({ instanceId: 'inst_m', gwPubKeyHex: GW_PUB });
  assert.equal(qRes.ok, false);
  assert.deepEqual(qRes.quotaLimit, QUOTA_ERROR_INFO);
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_old', 'dev_mid', 'dev_new']);
  assert.equal((await svc.getStatus()).maxRelayClients, 3);

  // 200 disconnectedCount: 0 removes dev_old from cached online IDs
  const d200 = await svc.disconnectSession({ deviceId: 'dev_old' });
  assert.equal(d200.ok, true);
  assert.equal(d200.disconnectedCount, 0);
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_mid', 'dev_new']);

  // 429 with & without Retry-After
  disconnectBehavior = async () => {
    throw new RelayAccountError('RATE_LIMITED', 429, 'RATE_LIMITED', { error: 'RATE_LIMITED', retryAfterSec: 15 });
  };
  const d429a = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(d429a.status, 429);
  assert.equal(d429a.retryAfterSec, 15);

  disconnectBehavior = async () => {
    throw new RelayAccountError('RATE_LIMITED', 429, 'RATE_LIMITED', { error: 'RATE_LIMITED' });
  };
  const d429b = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(d429b.status, 429);
  assert.equal(d429b.retryAfterSec, null);

  // 404 removes stale ID
  disconnectBehavior = async () => {
    throw new RelayAccountError('DEVICE_NOT_FOUND', 404, 'DEVICE_NOT_FOUND', { error: 'DEVICE_NOT_FOUND' });
  };
  const d404 = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(d404.status, 404);
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_new']);

  // 502 error
  disconnectBehavior = async () => {
    throw new RelayAccountError('BAD_GATEWAY', 502, 'BAD_GATEWAY', { error: 'POP unreachable' });
  };
  const d502 = await svc.disconnectSession({ deviceId: 'dev_new' });
  assert.equal(d502.status, 502);

  // Successful connect clears cache
  assignBehavior = async () => ({
    primaryPop: { popId: 'pop-2', wsUrl: 'wss://pop2.example/ws', regionId: 'us' },
    standbyPop: null,
    popTicketB64: Buffer.from('ticket').toString('base64'),
  });
  const okConn = await svc.connectInstance({ instanceId: 'inst_m', gwPubKeyHex: GW_PUB, forceRefreshPop: true });
  assert.equal(okConn.ok, true);
  assert.equal((await svc.getStatus()).onlineRelayDeviceIds, undefined);

  // 401 clears session
  disconnectBehavior = async () => {
    throw new RelayAccountError('UNAUTHORIZED', 401, 'UNAUTHORIZED', { error: 'UNAUTHORIZED' });
  };
  const d401 = await svc.disconnectSession({ deviceId: 'dev_new' });
  assert.equal(d401.status, 401);
  assert.equal(d401.accountStatus?.loggedIn, false);
  assert.ok(receivedAssignArgs.length >= 2);

  // Runtime bridgeMethods expose relayDisconnectSession & accept forceRefreshPop
  const runtime = createMobileRelayRuntime({
    filesystemApi: createMemoryFilesystem(),
    deviceLabel: 'Pixel-Runtime',
    platform: 'android',
    accountClient,
    nativeSecureStorage: undefined,
  });
  assert.equal(typeof runtime.bridgeMethods.relayDisconnectSession, 'function');
  const rtRes = await runtime.bridgeMethods.relayDisconnectSession({ deviceId: 'dev_x' });
  assert.equal(rtRes.status, 401);
  const rtConn = await runtime.bridgeMethods.relayConnectInstance({ instanceId: 'inst_m', forceRefreshPop: true });
  assert.equal(rtConn.ok, false);
  runtime.accountService.disposeAll();
});

test('mobileRelayAccountService and mobileRelaySecretStore cover cross-realm errors, getMe clearing, and native storage migration/fallbacks', async () => {
  const secretStore = createMemorySecretStore();
  let disconnectImpl = async () => ({ ok: false });
  let meIncludesActive = false;
  const accountClient = {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_m2',
        expiresAtMs: Date.now() + 60_000,
        user: { userId: 'u1', email: 'm@test.com', displayName: 'M', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      };
    },
    async getMe() {
      return {
        ok: true,
        user: { userId: 'u1', email: 'm@test.com', displayName: 'M', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: { max_clients: 3 },
        instances: [{ instanceId: 'inst_m', hostname: 'mh', gwPubKeyHex: GW_PUB, keyEpoch: 1, activePopId: 'p1', standbyPopId: null, activePopRegion: 'us', activePopHealthy: true, devices: [] }],
        devices: [],
        ...(meIncludesActive ? { activeClientSessions: [{ deviceId: 'live_1', label: 'Live', platform: 'ios', lastSeenMs: 100 }] } : {}),
      };
    },
    async authorizeDevice() {
      return { ok: true, device: { deviceId: 'self', userId: 'u1', instanceId: 'inst_m', clientPubKeyHex: 'c'.repeat(64), label: 'self', revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket() {
      throw new RelayAccountError('QUOTA_MAX_CLIENTS', 403, 'QUOTA_MAX_CLIENTS', {
        error: 'QUOTA_MAX_CLIENTS',
        limit: 3,
        current: 3,
        activeSessions: QUOTA_ERROR_INFO.activeSessions,
      });
    },
    async revokeUserDevice() {
      return { ok: true };
    },
    async disconnectUserSession(input) {
      return disconnectImpl(input);
    },
    async logout() {
      return { ok: true };
    },
  };

  const bridge = createMobileRelayBridge({
    registerSession: () => ({ connect: async () => {} }),
    isRelayUrl: () => true,
    disposeAll: () => {},
  });
  const svc = createMobileRelayAccountService({
    relayBridge: bridge,
    secretStore,
    accountClient,
    deviceLabel: 'Pixel-Edge',
    platform: 'android',
  });

  await svc.login({ email: 'm@test.com', password: 'pw' });
  await svc.connectInstance({ instanceId: 'inst_m', gwPubKeyHex: GW_PUB });
  await svc.revokeDevice({ deviceId: 'dev_old' });
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['dev_mid', 'dev_new']);

  meIncludesActive = true;
  assert.deepEqual((await svc.getStatus()).onlineRelayDeviceIds, ['live_1']);

  // { ok: false } missing fields
  const dFalse = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(dFalse.ok, false);
  assert.equal(dFalse.deviceId, 'dev_mid');
  assert.equal(dFalse.disconnectedCount, 0);

  // Strict cross-realm object without/with status & code
  disconnectImpl = async () => {
    throw { name: 'RelayAccountError', message: 'cross realm bare' };
  };
  const dCrossBare = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(dCrossBare.ok, false);
  assert.equal(dCrossBare.status, undefined);

  disconnectImpl = async () => {
    throw { name: 'RelayAccountError', status: 401, code: 'EXPIRED', message: 'expired' };
  };
  const dCross401 = await svc.disconnectSession({ deviceId: 'dev_mid' });
  assert.equal(dCross401.status, 401);
  assert.equal(dCross401.code, 'EXPIRED');

  // Native secure storage migration, cleanup, and error fallbacks exercised via createMobileRelayRuntime public API
  const legacySessionPayload = JSON.stringify({
    controlPlaneUrl: 'https://broker.hermesflux.com',
    sessionToken: 'tok_legacy',
    userId: 'u1',
    expiresAtMs: Date.now() + 60_000,
  });
  const fsMem = createMemoryFilesystem();
  fsMem.files.set('relay-secrets.json', JSON.stringify({ 'relay:account-session:v1': legacySessionPayload }));
  const nativeMap = new Map();
  let failNativeGet = false;
  let failNativeSet = false;
  let failNativeRemove = false;
  let failWriteFile = false;
  const rtFs = {
    readFile: (args) => fsMem.readFile(args),
    writeFile: async (args) => {
      if (failWriteFile) throw new Error('disk full');
      return fsMem.writeFile(args);
    },
  };
  const nativeSecureStorage = {
    async get({ key }) {
      if (failNativeGet) throw new Error('native get fail');
      return { value: nativeMap.has(key) ? nativeMap.get(key) : null };
    },
    async set({ key, value }) {
      if (failNativeSet) throw new Error('native set fail');
      nativeMap.set(key, value);
    },
    async remove({ key }) {
      if (failNativeRemove) throw new Error('native remove fail');
      nativeMap.delete(key);
    },
  };
  const rt = createMobileRelayRuntime({
    filesystemApi: rtFs,
    deviceLabel: 'Pixel-Native',
    platform: 'android',
    accountClient,
    nativeSecureStorage,
  });
  // Migrate legacy sandbox session into native storage on getStatus()
  assert.equal((await rt.accountService.getStatus()).loggedIn, true);
  assert.ok(nativeMap.has('relay:account-session:v1'));
  // login() writes to native storage & cleans up legacy sandbox entry
  await rt.accountService.login({ email: 'm@test.com', password: 'pw' });
  // Native get failure falls through to sandbox file on a fresh runtime
  fsMem.files.set('relay-secrets.json', JSON.stringify({ 'relay:account-session:v1': legacySessionPayload }));
  failNativeGet = true;
  failNativeSet = true;
  const rtFallback = createMobileRelayRuntime({
    filesystemApi: rtFs,
    deviceLabel: 'Pixel-Fallback',
    platform: 'android',
    accountClient,
    nativeSecureStorage,
  });
  assert.equal((await rtFallback.accountService.getStatus()).loggedIn, true);
  // Sandbox writeFile failure on setSecret & deleteSecret with native remove failure
  failWriteFile = true;
  await rtFallback.accountService.login({ email: 'm@test.com', password: 'pw' });
  failNativeRemove = true;
  await rtFallback.accountService.logout();
  // Successful sandbox delete after native remove failure
  failWriteFile = false;
  await rt.accountService.logout();
  rt.accountService.disposeAll();
  rtFallback.accountService.disposeAll();
});

test('mobileRelayAccountService.updateGatewayAccess and connectInstance gatewayQuotaLimit cover 200/400/401/429', async () => {
  const secretStore = createMemorySecretStore();
  let updateImpl = async () => ({
    ok: true,
    limit: 2,
    admittedCount: 1,
    admittedInstanceIds: ['inst_m'],
    pausedInstanceIds: ['inst_p'],
    stoppedInstanceIds: ['inst_p'],
  });
  let assignImpl = async () => {
    throw new RelayAccountError('GATEWAY_RELAY_DISABLED', 403, 'GATEWAY_RELAY_DISABLED', {
      instanceId: 'inst_m',
      limit: 2,
      admittedCount: 2,
      onlineCount: 2,
      gateways: [],
    });
  };
  const accountClient = {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_gw_lim',
        expiresAtMs: Date.now() + 60_000,
        user: { userId: 'u1', email: 'm@test.com', displayName: 'M', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
      };
    },
    async getMe() {
      return {
        ok: true,
        user: { userId: 'u1', email: 'm@test.com', displayName: 'M', policyId: 'free', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: { max_clients: 3, max_gateways: 2 },
        instances: [
          { instanceId: 'inst_m', hostname: 'mh', gwPubKeyHex: GW_PUB, keyEpoch: 1, relayEnabled: false, activePopId: null, standbyPopId: null, activePopRegion: null, activePopHealthy: false, devices: [] },
        ],
        devices: [],
      };
    },
    async authorizeDevice() {
      return { ok: true, device: { deviceId: 'self', userId: 'u1', instanceId: 'inst_m', clientPubKeyHex: 'b'.repeat(64), label: 'self', revokedAtMs: null, revocationEpoch: 0 } };
    },
    async assignClientTicket() {
      return assignImpl();
    },
    async updateGatewayAccess(input) {
      return updateImpl(input);
    },
    async logout() {
      return { ok: true };
    },
  };
  const bridge = createMobileRelayBridge({
    registerSession: () => ({ connect: async () => {}, isConnected: () => true, dispose: () => {} }),
    isRelayUrl: () => true,
    disposeAll: () => {},
  });
  const svc = createMobileRelayAccountService({
    relayBridge: bridge,
    secretStore,
    accountClient,
    deviceLabel: 'Pixel-GW',
    platform: 'android',
  });

  // 400 invalid input & 401 signed out
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: null })).statusCode, 400);
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_m'] })).statusCode, 401);

  await svc.login({ email: 'm@test.com', password: 'pw' });
  const r200 = await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_m'] });
  assert.equal(r200.ok, true);
  assert.equal(r200.limit, 2);
  assert.deepEqual(r200.pausedInstanceIds, ['inst_p']);

  // 403 GATEWAY_RELAY_DISABLED enriches connectInstance with gatewayQuotaLimit
  const connRes = await svc.connectInstance({ instanceId: 'inst_m', gwPubKeyHex: GW_PUB });
  assert.equal(connRes.ok, false);
  assert.equal(connRes.gatewayQuotaLimit?.kind, 'paused');

  // 429 rate limited
  updateImpl = async () => {
    throw new RelayAccountError('RATE_LIMITED', 429, 'RATE_LIMITED', { retryAfterSec: 18 });
  };
  const r429 = await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_m'] });
  assert.equal(r429.ok, false);
  assert.equal(r429.statusCode, 429);
  assert.equal(r429.retryAfterSec, 18);

  // Generic error, non-RelayAccountError, missing ok/pausedInstanceIds
  updateImpl = async () => { throw new Error('mobile boom'); };
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_m'] })).ok, false);
  updateImpl = async () => ({ limit: 2, admittedCount: 0, admittedInstanceIds: [], pausedInstanceIds: undefined });
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: [] })).ok, true);
  updateImpl = async () => { throw new RelayAccountError('ERR', 500, 'SERVER_ERR', {}); };
  assert.equal((await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_m'] })).statusCode, 500);

  // 401 clears session
  updateImpl = async () => {
    throw new RelayAccountError('UNAUTHORIZED', 401, 'UNAUTHORIZED', {});
  };
  const r401 = await svc.updateGatewayAccess({ admittedInstanceIds: ['inst_m'] });
  assert.equal(r401.ok, false);
  assert.equal(r401.statusCode, 401);
  assert.equal(r401.status?.loggedIn, false);

  const runtime = createMobileRelayRuntime({
    filesystemApi: createMemoryFilesystem(),
    deviceLabel: 'Pixel-RT',
    platform: 'android',
    accountClient,
    nativeSecureStorage: undefined,
  });
  assert.equal(typeof runtime.bridgeMethods.relayUpdateGatewayAccess, 'function');
  assert.equal((await runtime.bridgeMethods.relayUpdateGatewayAccess({ admittedInstanceIds: ['inst_m'] })).statusCode, 401);
  runtime.accountService.disposeAll();
});
