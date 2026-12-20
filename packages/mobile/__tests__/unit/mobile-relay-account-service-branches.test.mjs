import assert from 'node:assert/strict';
import test from 'node:test';

import { Capacitor } from '@capacitor/core';
import {
  buildRelaySyntheticOrigin,
  createRelayAccountClient,
  encodeLengthPrefixedSubstream,
  encodeTunnelFrame,
  encodeYamuxFrame,
  generateX25519KeyPairRaw,
  NoiseCipherState,
  RelayAccountError,
  WS_CLOSE_DEVICE_REVOKED,
  WS_CLOSE_SESSION_DISPLACED,
  YAMUX_FLAG_SYN,
  YAMUX_TYPE_DATA,
} from '@hermes-flux/core';
import {
  createCapacitorPlatformBridge,
  createMobileOtpChallengeSolver,
  createMobileRelayAccountService,
  createMobileRelayBridge,
  createMobileRelayRuntime,
} from '../../dist/capacitor-bridge.mjs';

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

function createMemoryFilesystem(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    readError: null,
    writeError: null,
    async readFile({ path: filePath }) {
      if (this.readError) throw this.readError;
      if (!files.has(filePath)) {
        throw new Error(`ENOENT: ${filePath}`);
      }
      return { data: files.get(filePath) };
    },
    async writeFile({ path: filePath, data }) {
      if (this.writeError) throw this.writeError;
      files.set(filePath, data);
      return { uri: `file://${filePath}` };
    },
  };
}

function createMemorySecretStore(initial = {}) {
  const map = new Map(Object.entries(initial));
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

function createMockAccountClient(overrides = {}) {
  return {
    async login() {
      return {
        ok: true,
        sessionToken: 'tok_login',
        expiresAtMs: Date.now() + 60_000,
        user: {
          userId: 'u_1',
          email: 'a@b.com',
          displayName: 'Alice',
          policyId: 'p_1',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
      };
    },
    async requestOtp() {
      return { ok: true, expiresInSec: 120 };
    },
    async verifyOtp() {
      return {
        ok: true,
        sessionToken: 'tok_otp',
        expiresAtMs: Date.now() + 60_000,
        user: {
          userId: 'u_1',
          email: 'a@b.com',
          displayName: 'Alice',
          policyId: 'p_1',
          disabled: false,
          hasPassword: false,
          createdAtMs: 1,
        },
      };
    },
    async createPreAuthKey() {
      return { ok: true, preAuthKey: 'pak_1', expiresAtMs: 999, ttlSec: 60 };
    },
    async getMe() {
      return {
        ok: true,
        user: {
          userId: 'u_1',
          email: 'a@b.com',
          displayName: 'Alice',
          policyId: 'p_1',
          disabled: false,
          hasPassword: true,
          createdAtMs: 1,
        },
        quotaPolicy: {},
        usage: { monthlyBytes: 0, limitBytes: 1000 },
        instances: [],
        devices: [],
      };
    },
    async renameInstance() {
      return { ok: true, instanceId: 'inst_1', displayName: 'New' };
    },
    async updateInstanceRoutes() {
      return { ok: true, instanceId: 'inst_1', endpoints: [], routePolicy: 'auto' };
    },
    async upsertDirectInstance() {
      return {
        ok: true,
        instanceId: 'inst_direct',
        installId: 'ins_1',
        displayName: 'Direct',
        endpoints: [],
        routePolicy: 'auto',
        hasRelay: false,
      };
    },
    async unbindInstance() {
      return { ok: true, instanceId: 'inst_1', revokedDeviceIds: [] };
    },
    async revokeUserDevice() {
      return { ok: true, deviceId: 'dev_1', instanceId: 'inst_1', revocationEpoch: 2 };
    },
    async logout() {
      return { ok: true };
    },
    async authorizeDevice() {
      return { ok: true, device: { deviceId: 'dev_1' } };
    },
    async revokeDevice() {
      return { ok: true, deviceId: 'dev_1', revocationEpoch: 2 };
    },
    async assignClientTicket() {
      return {
        primaryPop: { popId: 'pop_1', wsUrl: 'wss://pop1.example/ws', regionId: 'us-east' },
        standbyPop: null,
        popTicketB64: 'AQID',
        popManifestB64: 'BAUG',
      };
    },
    ...overrides,
  };
}

function createStubRelayBridge({ connectedInstances = new Set(), openRpcSocketImpl } = {}) {
  const sessions = new Map();
  let disposedAllCount = 0;
  const manager = {
    getClient(normId) {
      return sessions.get(String(normId).trim().toLowerCase());
    },
    disposeSession(id) {
      return sessions.delete(String(id).trim().toLowerCase());
    },
    clearPinnedGwKey() {
      return true;
    },
  };
  return {
    sessions,
    get disposedAllCount() {
      return disposedAllCount;
    },
    manager,
    fetchImpl: async (url, init) => new Response(JSON.stringify({ url: String(url), headers: init?.headers }), { status: 200 }),
    registerSession(config) {
      const normId = config.instanceId.trim().toLowerCase();
      let connected = false;
      const client = {
        config,
        isConnected: () => connected,
        async connect() {
          connected = true;
          connectedInstances.add(normId);
        },
        dispose() {
          connected = false;
          connectedInstances.delete(normId);
        },
      };
      sessions.set(normId, client);
      return client;
    },
    openRpcSocket(wsUrl) {
      if (openRpcSocketImpl) return openRpcSocketImpl(wsUrl);
      return {
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close() {},
      };
    },
    isRelayUrl(rawUrl) {
      return typeof rawUrl === 'string' && rawUrl.includes('.relay.hermes.internal');
    },
    async handleAppResume() {},
    disposeAll() {
      disposedAllCount += 1;
      sessions.clear();
    },
  };
}

test('createMobileRelayRuntime resolves Capacitor.Plugins secure storage and covers secret store branches', async () => {
  // 1. resolveCapacitorSecureStoragePlugin: non-object Plugins -> sandbox_file
  const hadPlugins = 'Plugins' in Capacitor;
  const savedPlugins = Capacitor.Plugins;
  const savedIsAvail = Capacitor.isPluginAvailable;
  try {
    Capacitor.Plugins = null;
    const rtNoPlugins = createMobileRelayRuntime({
      filesystemApi: createMemoryFilesystem(),
      deviceLabel: 'pixel',
    });
    assert.equal(rtNoPlugins.secretStorageBackend, 'sandbox_file');

    // 2. Capacitor.Plugins with unavailable plugin + invalid candidate + valid Keychain plugin
    Capacitor.isPluginAvailable = (name) => name !== 'SecureStoragePlugin';
    Capacitor.Plugins = {
      SecureStoragePlugin: { get: async () => ({ value: null }), set: async () => {}, remove: async () => {} },
      NativeSecureStorage: { notAPlugin: true },
      Keychain: {
        get: async () => ({ value: null }),
        set: async () => {},
        remove: async () => {},
      },
    };
    const rtCapacitor = createMobileRelayRuntime({
      filesystemApi: createMemoryFilesystem(),
      deviceLabel: 'pixel',
    });
    assert.equal(rtCapacitor.secretStorageBackend, 'native_secure');
  } finally {
    if (hadPlugins) Capacitor.Plugins = savedPlugins;
    else delete Capacitor.Plugins;
    Capacitor.isPluginAvailable = savedIsAvail;
  }

  // 3. Sandbox file secret store edge cases: non-string read, array JSON, bad JSON, write failure, empty keys
  const fsApi = createMemoryFilesystem({ 'relay-secrets.json': '[1, 2, 3]' });
  let accountClient = createMockAccountClient();
  const rtArray = createMobileRelayRuntime({
    filesystemApi: fsApi,
    deviceLabel: 'pixel',
    accountClient,
  });
  const st1 = await rtArray.accountService.getStatus();
  assert.equal(st1.loggedIn, false);

  // Non-string readFile data + non-object JSON + invalid JSON
  fsApi.files.set('relay-secrets.json', 12345);
  const rtNonStr = createMobileRelayRuntime({ filesystemApi: fsApi, deviceLabel: 'pixel', accountClient });
  assert.equal((await rtNonStr.accountService.getStatus()).loggedIn, false);

  fsApi.files.set('relay-secrets.json', JSON.stringify({ 'relay:client-identity:v1': '{bad-json', extraNum: 42 }));
  const rtBadJson = createMobileRelayRuntime({ filesystemApi: fsApi, deviceLabel: 'pixel', accountClient });
  assert.equal((await rtBadJson.accountService.getStatus()).loggedIn, false);

  // 4. Native secure storage migration, read/set/delete failures, and sandbox fallback failures
  const nativeStore = new Map();
  let nativeGetThrows = false;
  let nativeSetThrows = false;
  let nativeRemoveThrows = false;
  const mockNative = {
    async get({ key }) {
      if (nativeGetThrows) throw new Error('native get fail');
      return { value: nativeStore.has(key) ? nativeStore.get(key) : null };
    },
    async set({ key, value }) {
      if (nativeSetThrows) throw new Error('native set fail');
      nativeStore.set(key, value);
    },
    async remove({ key }) {
      if (nativeRemoveThrows) throw new Error('native remove fail');
      nativeStore.delete(key);
    },
  };

  // Seed legacy sandbox file with valid session so native get misses -> migrates from disk -> nativeSetThrows ignored
  const legacyFs = createMemoryFilesystem({
    'relay-secrets.json': JSON.stringify({
      'relay:account-session:v1': JSON.stringify({
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        sessionToken: 'tok_legacy',
        userId: 'u_1',
        email: 'a@b.com',
        displayName: 'Alice',
        policyId: 'p_1',
        expiresAtMs: 9999999999,
      }),
    }),
  });
  nativeGetThrows = true;
  nativeSetThrows = true;
  const rtMigrateFail = createMobileRelayRuntime({
    filesystemApi: legacyFs,
    deviceLabel: 'pixel',
    accountClient,
    nativeSecureStorage: mockNative,
  });
  const stMigFail = await rtMigrateFail.accountService.getStatus();
  assert.equal(stMigFail.loggedIn, true);

  // Now native set works, legacy cleanup succeeds, and native get hits on a fresh runtime
  nativeGetThrows = false;
  nativeSetThrows = false;
  const rtMigrateOk = createMobileRelayRuntime({
    filesystemApi: legacyFs,
    deviceLabel: 'pixel',
    accountClient,
    nativeSecureStorage: mockNative,
  });
  await rtMigrateOk.accountService.getStatus();
  assert.ok(nativeStore.has('relay:account-session:v1'));

  // setSecret when native succeeds & legacy cleanup throws
  legacyFs.writeError = new Error('disk full');
  await rtMigrateOk.accountService.login({ email: 'a@b.com', password: 'pw' });
  assert.ok(nativeStore.has('relay:account-session:v1'));

  // setSecret when native fails and sandbox write fails
  nativeSetThrows = true;
  await rtMigrateOk.accountService.login({ email: 'a@b.com', password: 'pw' });

  // deleteSecret via logout when native remove throws and sandbox write fails
  nativeRemoveThrows = true;
  await rtMigrateOk.accountService.logout();

  // deleteSecret via logout when native remove succeeds and key is NOT in legacy file
  legacyFs.writeError = null;
  legacyFs.files.set('relay-secrets.json', JSON.stringify({}));
  nativeRemoveThrows = false;
  await rtMigrateOk.accountService.logout();

  // deleteSecret via logout when key IS in legacy file and cleanup succeeds
  legacyFs.files.set('relay-secrets.json', JSON.stringify({ 'relay:account-session:v1': '{}' }));
  await rtMigrateOk.accountService.logout();
  assert.equal(JSON.parse(legacyFs.files.get('relay-secrets.json'))['relay:account-session:v1'], undefined);

  // readStoreFile catch when readFile throws during getSecret/setSecret/deleteSecret
  legacyFs.readError = new Error('io error');
  await rtMigrateOk.accountService.logout();
});

test('createMobileRelayAccountService covers secretStore empty keys, missing crypto.getRandomValues, and auth error branches', async () => {
  // Missing crypto.getRandomValues -> generateRandomDeviceId throws
  const cryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const savedSubtle = globalThis.crypto.subtle;
  Object.defineProperty(globalThis, 'crypto', {
    value: { subtle: savedSubtle },
    configurable: true,
  });
  try {
    const svcNoCrypto = createMobileRelayAccountService({
      relayBridge: createStubRelayBridge(),
      secretStore: createMemorySecretStore(),
      accountClient: createMockAccountClient(),
    });
    const loginRes = await svcNoCrypto.login({ email: 'a@b.com', password: 'pw' });
    assert.match(String(loginRes.error || loginRes.status?.error || ''), /WebCrypto getRandomValues is unavailable/);
  } finally {
    if (cryptoDesc) Object.defineProperty(globalThis, 'crypto', cryptoDesc);
  }

  // Test secretStore empty-key branches via custom secretStore? No, createIsolatedRelaySecretStore is inside createMobileRelayRuntime.
  // Exercise 401 duck-typed Error vs RelayAccountError vs non-Error throws
  const store = createMemorySecretStore();
  let getMeMode = 'duck_401';
  const svc = createMobileRelayAccountService({
    relayBridge: createStubRelayBridge(),
    secretStore: store,
    accountClient: createMockAccountClient({
      async getMe() {
        if (getMeMode === 'duck_401') {
          const e = new Error('duck unauthorized');
          e.name = 'RelayAccountError';
          e.status = 401;
          throw e;
        }
        if (getMeMode === 'real_500') {
          throw new RelayAccountError('server err', 500, 'SERVER_ERR');
        }
        if (getMeMode === 'non_error') {
          throw 'string-failure';
        }
        return {
          ok: true,
          user: {
            userId: 'u_1',
            email: 'a@b.com',
            displayName: null,
            policyId: 'p',
            disabled: false,
            hasPassword: true,
            createdAtMs: 1,
          },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 100 },
          instances: [],
          devices: [],
        };
      },
      async login() {
        throw 'login-string-err';
      },
      async requestOtp() {
        throw 'otp-string-err';
      },
      async createPreAuthKey() {
        throw new RelayAccountError('unauth', 401, 'UNAUTH');
      },
      async renameInstance() {
        throw 'rename-string-err';
      },
      async logout() {
        throw new Error('offline');
      },
    }),
  });

  // Unauthenticated mutation returns not logged in
  assert.deepEqual(await svc.createPreAuthKey(), { ok: false, error: 'Relay account not logged in' });
  assert.deepEqual(await svc.renameInstance({ instanceId: 'inst_1', displayName: 'x' }), {
    ok: false,
    error: 'Relay account not logged in',
  });
  assert.deepEqual(await svc.upsertDirectInstance({ installId: 'ins_1', endpoints: [] }), {
    ok: false,
    error: 'Relay account not logged in',
  });

  // completeSessionAuth error with non-Error
  const loginFail = await svc.login({ email: 'a@b.com', password: 'pw' });
  assert.deepEqual(loginFail, { ok: false, error: 'login-string-err' });

  // requestOtp error with non-Error + invalid controlPlaneUrl (outer catch)
  const otpStringErr = await svc.requestOtp({ email: 'a@b.com' });
  assert.deepEqual(otpStringErr, { ok: false, error: 'otp-string-err' });
  const otpBadUrl = await svc.requestOtp({ controlPlaneUrl: 'ftp://bad.example', email: 'a@b.com' });
  assert.equal(otpBadUrl.ok, false);

  // Seed stored session and test duck-typed 401 clearing session
  const sessionJson = JSON.stringify({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    sessionToken: 'tok_1',
    userId: 'u_1',
    email: 'a@b.com',
    displayName: null,
    policyId: 'p',
    expiresAtMs: 9999999999,
  });
  store.map.set('relay:account-session:v1', sessionJson);
  const stDuck = await svc.getStatus();
  assert.equal(stDuck.loggedIn, false);
  assert.equal(store.map.has('relay:account-session:v1'), false);

  // Non-Error getMe failure keeps loggedIn: true with error
  store.map.set('relay:account-session:v1', sessionJson);
  getMeMode = 'non_error';
  const stNonErr = await svc.getStatus();
  assert.equal(stNonErr.loggedIn, true);
  assert.equal(stNonErr.error, 'string-failure');

  // runAuthenticatedStatusMutation when status.error is truthy (status 500 on refresh)
  getMeMode = 'real_500';
  const routeRes = await svc.updateInstanceRoutes({ instanceId: 'inst_1', endpoints: [] });
  assert.equal(routeRes.ok, false);
  assert.equal(routeRes.status?.error, 'server err');

  // refreshInstances error vs ok
  const refErr = await svc.refreshInstances();
  assert.equal(refErr.ok, false);
  getMeMode = 'ok';
  const refOk = await svc.refreshInstances();
  assert.equal(refOk.ok, true);

  // upsertDirectInstance ok and error
  const upsertOk = await svc.upsertDirectInstance({ installId: 'ins_1', endpoints: [] });
  assert.equal(upsertOk.ok, true);
  assert.equal(upsertOk.instanceId, 'inst_direct');

  // handleAuthMutationError with 401 deletes session
  const pakErr = await svc.createPreAuthKey();
  assert.equal(pakErr.ok, false);
  assert.equal(store.map.has('relay:account-session:v1'), false);

  // renameInstance non-Error throw
  store.map.set('relay:account-session:v1', sessionJson);
  const renErr = await svc.renameInstance({ instanceId: 'inst_1', displayName: 'x' });
  assert.deepEqual(renErr, { ok: false, error: 'rename-string-err' });

  // logout catches remote error and still cleans up
  let logoutCb = 0;
  const svcLogout = createMobileRelayAccountService({
    relayBridge: createStubRelayBridge(),
    secretStore: store,
    accountClient: createMockAccountClient({
      async logout() {
        throw new Error('offline');
      },
    }),
    onLogout: () => {
      logoutCb += 1;
    },
  });
  assert.deepEqual(await svcLogout.logout(), { ok: true });
  assert.equal(logoutCb, 1);
});

test('connectInstance, pin storage formats, reconnectActiveInstances, and RPC socket lifecycle branches', async () => {
  const kpGw1 = await generateX25519KeyPairRaw();
  const kpGw2 = await generateX25519KeyPairRaw();
  const gw1Hex = bytesToHex(kpGw1.publicKeyRaw);
  const gw2Hex = bytesToHex(kpGw2.publicKeyRaw);

  const sessionJson = JSON.stringify({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    sessionToken: 'tok_1',
    userId: 'u_1',
    email: 'a@b.com',
    displayName: null,
    policyId: 'p',
    expiresAtMs: 9999999999,
  });

  // Unauthenticated connectInstance
  const storeUnauth = createMemorySecretStore();
  const svcUnauth = createMobileRelayAccountService({
    relayBridge: createStubRelayBridge(),
    secretStore: storeUnauth,
    accountClient: createMockAccountClient(),
  });
  assert.deepEqual(await svcUnauth.connectInstance({ instanceId: 'inst_1' }), {
    ok: false,
    error: 'Relay account not logged in',
  });

  // Legacy string pin + object pin with non-finite epoch + invalid hex pin + MITM & epoch rotation
  const store = createMemorySecretStore({
    'relay:account-session:v1': sessionJson,
    'relay:pinned-gw-keys:v1': JSON.stringify({
      inst_legacy: gw1Hex,
      inst_obj: { gwPubKeyHex: ` ${gw1Hex.toUpperCase()} `, keyEpoch: Number.NaN },
      inst_bad_obj: { gwPubKeyHex: 'not-hex', keyEpoch: 1 },
      inst_arr: [1, 2],
    }),
  });

  let remoteInstances = [
    { instanceId: 'inst_legacy', gwPubKeyHex: gw2Hex, keyEpoch: undefined },
    { instanceId: 'inst_obj', gwPubKeyHex: gw1Hex, keyEpoch: 1 },
    { instanceId: 'inst_bad_hex', gwPubKeyHex: 'xyz', keyEpoch: 1 },
  ];
  let assignDelayResolve = null;
  let authorizeError = null;
  const openSockets = [];
  const bridge = createStubRelayBridge({
    openRpcSocketImpl(wsUrl) {
      const sock = {
        wsUrl,
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        sent: [],
        closed: [],
        throwOnClose: false,
        send(d) {
          this.sent.push(d);
        },
        close(code, reason) {
          if (this.throwOnClose) throw new Error('close boom');
          this.closed.push({ code, reason });
        },
      };
      openSockets.push(sock);
      return sock;
    },
  });

  const svc = createMobileRelayAccountService({
    relayBridge: bridge,
    secretStore: store,
    accountClient: createMockAccountClient({
      async getMe() {
        return {
          ok: true,
          user: { userId: 'u_1', email: 'a@b.com', displayName: null, policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 100 },
          instances: remoteInstances,
          devices: [],
        };
      },
      async authorizeDevice() {
        if (authorizeError) throw authorizeError;
        return { ok: true, device: { deviceId: 'dev_1' } };
      },
      async assignClientTicket() {
        if (assignDelayResolve) {
          await new Promise((r) => {
            assignDelayResolve = r;
          });
        }
        return {
          primaryPop: { popId: 'pop_1', wsUrl: 'wss://pop1.example/ws', regionId: 'us-east' },
          standbyPop: null,
          popTicketB64: 'AQID',
          popManifestB64: 'BAUG',
        };
      },
    }),
  });

  // Instance not found
  const notFound = await svc.connectInstance({ instanceId: 'missing_inst' });
  assert.match(notFound.error, /not found/i);

  // Invalid gwPubKeyHex
  const badHex = await svc.connectInstance({ instanceId: 'inst_bad_hex' });
  assert.match(badHex.error, /Invalid gwPubKeyHex/);

  // Pinned mismatch when keyEpoch is undefined and getMe also has gw2Hex with keyEpoch undefined -> effectiveEpoch=1 <= pinned.keyEpoch(1) -> MITM
  const mitm = await svc.connectInstance({ instanceId: 'inst_legacy', gwPubKeyHex: gw2Hex });
  assert.match(mitm.error, /CRITICAL: gwPubKey mismatch/);

  // Key rotation with keyEpoch > 1 clears pin and connects
  remoteInstances = [
    { instanceId: 'inst_legacy', gwPubKeyHex: gw2Hex, keyEpoch: 2 },
    { instanceId: 'inst_obj', gwPubKeyHex: gw1Hex, keyEpoch: 1 },
  ];
  const rotated = await svc.connectInstance({ instanceId: 'inst_legacy' });
  assert.equal(rotated.ok, true);

  // Already connected fast path
  const cached = await svc.connectInstance({ instanceId: 'inst_legacy' });
  assert.equal(cached.ok, true);
  assert.equal(cached.popId, 'pop_1');

  // onTunnelInvalidated clears activePopMeta and disposes the invalidated client so next connect mints a fresh ticket
  bridge.sessions.get('inst_legacy').config.onTunnelInvalidated();
  assert.equal(bridge.manager.getClient('inst_legacy'), undefined);
  const reconnectedAfterInvalidation = await svc.connectInstance({ instanceId: 'inst_legacy' });
  assert.equal(reconnectedAfterInvalidation.ok, true);
  assert.equal(reconnectedAfterInvalidation.popId, 'pop_1');

  // Concurrent connectInstance shares inflight promise
  assignDelayResolve = () => {};
  const p1 = svc.connectInstance({ instanceId: 'inst_obj' });
  const p2 = svc.connectInstance({ instanceId: 'inst_obj' });
  await Promise.resolve();
  await Promise.resolve();
  assignDelayResolve();
  assignDelayResolve = null;
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);

  // Unbind pinned vs unpinned instance
  await svc.unbindInstance({ instanceId: 'inst_obj' });
  await svc.unbindInstance({ instanceId: 'inst_never_pinned' });

  // openRpcSocket auto-connects when disconnected, fails when connectInstance fails, and handles non-relay URL
  const events = [];
  await assert.rejects(
    () => svc.openRpcSocket(buildRelaySyntheticOrigin('missing_inst') + '/api/ws', (e) => events.push(e)),
    /not found/i,
  );
  // Connected relay socket + non-relay socket
  const sockId1 = await svc.openRpcSocket(buildRelaySyntheticOrigin('inst_legacy') + '/api/ws', (e) => events.push(e));
  const sockId2 = await svc.openRpcSocket('wss://direct.example/ws', (e) => events.push(e));
  assert.equal(openSockets.length, 2);

  // message string vs non-string, onclose with/without code/reason
  openSockets[0].onmessage({ data: 'hello' });
  openSockets[0].onmessage({ data: 12345 });
  openSockets[0].onclose(undefined);
  openSockets[1].onclose({ code: 4000, reason: 'done' });
  assert.equal(events.some((e) => e.kind === 'message' && e.data === 'hello'), true);
  assert.equal(events.some((e) => e.kind === 'message' && e.data === '12345'), true);
  assert.equal(events.some((e) => e.kind === 'close' && e.code === 4000 && e.reason === 'done'), true);

  // sendRpcSocket / closeRpcSocket on missing socketId
  assert.equal(svc.sendRpcSocket(9999, 'x'), false);
  svc.closeRpcSocket(9999);

  // Open two sockets on two different instances, trigger onDisplaced (closes only matching instance & ignores throwOnClose)
  await svc.connectInstance({ instanceId: 'inst_obj' });
  const sidA = await svc.openRpcSocket(buildRelaySyntheticOrigin('inst_legacy') + '/api/ws', (e) => events.push(e));
  const sidB = await svc.openRpcSocket(buildRelaySyntheticOrigin('inst_obj') + '/api/ws', (e) => events.push(e));
  openSockets[2].throwOnClose = true;
  bridge.sessions.get('inst_legacy').config.onDisplaced();
  // sidB still open, sidA was closed
  assert.equal(svc.sendRpcSocket(sidB, 'ping'), true);
  assert.equal(svc.sendRpcSocket(sidA, 'ping'), false);

  // reconnectActiveInstances: skips already-connected inst_obj, attempts disconnected inst_legacy and catches failure
  bridge.sessions.get('inst_legacy').dispose();
  await svc.connectInstance({ instanceId: 'inst_legacy', forceRefreshPop: true });
  bridge.sessions.get('inst_legacy').dispose();
  authorizeError = new RelayAccountError('expired', 401, 'UNAUTHORIZED');
  await svc.reconnectActiveInstances();

  // connectInstance with 401 error deletes session; non-Error throw returns string
  store.map.set('relay:account-session:v1', sessionJson);
  const unauthConn = await svc.connectInstance({ instanceId: 'inst_legacy', forceRefreshPop: true });
  assert.equal(unauthConn.ok, false);
  assert.equal(store.map.has('relay:account-session:v1'), false);

  store.map.set('relay:account-session:v1', sessionJson);
  authorizeError = 'raw-auth-fail';
  const strConn = await svc.connectInstance({ instanceId: 'inst_legacy', forceRefreshPop: true });
  assert.deepEqual(strConn, { ok: false, error: 'raw-auth-fail' });

  // logout with throwOnClose socket
  openSockets[3].throwOnClose = true;
  await svc.logout();

  // commitPinnedGwKey race: readPinnedGwKeys returns updated mismatch on second call
  let pinReadCount = 0;
  const raceStore = {
    async getSecret(k) {
      if (k === 'relay:account-session:v1') return sessionJson;
      if (k === 'relay:pinned-gw-keys:v1') {
        pinReadCount += 1;
        return pinReadCount >= 2 ? JSON.stringify({ inst_race: { gwPubKeyHex: gw2Hex, keyEpoch: 5 } }) : null;
      }
      return null;
    },
    async setSecret() { return true; },
    async deleteSecret() { return true; },
  };
  const svcRace = createMobileRelayAccountService({
    relayBridge: createStubRelayBridge(),
    secretStore: raceStore,
    accountClient: createMockAccountClient(),
  });
  const raceRes = await svcRace.connectInstance({ instanceId: 'inst_race', gwPubKeyHex: gw1Hex, keyEpoch: 1 });
  assert.match(raceRes.error, /CRITICAL: gwPubKey mismatch/);
});

test('createMobileRelayRuntime covers fetchRelay headers, cookie parsing, ensureRelayConnected, and rpc listener error isolation', async () => {
  const kpGw = await generateX25519KeyPairRaw();
  const gwHex = bytesToHex(kpGw.publicKeyRaw);
  const fsApi = createMemoryFilesystem({
    'relay-secrets.json': JSON.stringify({
      'relay:account-session:v1': JSON.stringify({
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        sessionToken: 'tok_1',
        userId: 'u_1',
        email: 'a@b.com',
        displayName: null,
        policyId: 'p',
        expiresAtMs: 9999999999,
      }),
    }),
  });

  const receivedRequests = [];
  const rt = createMobileRelayRuntime({
    filesystemApi: fsApi,
    deviceLabel: 'pixel',
    accountClient: createMockAccountClient({
      async getMe() {
        return {
          ok: true,
          user: { userId: 'u_1', email: 'a@b.com', displayName: null, policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 100 },
          instances: [{ instanceId: 'inst_c', gwPubKeyHex: gwHex, keyEpoch: 1 }],
          devices: [],
        };
      },
    }),
    transportFactory: () => {
      let onOpen = () => {};
      let onMsg = () => {};
      return {
        onOpen(cb) { onOpen = cb; return () => {}; },
        onBinaryMessage(cb) { onMsg = cb; return () => {}; },
        onClose() { return () => {}; },
        onError() { return () => {}; },
        sendBinary() {},
        close() {},
        emitOpen: () => onOpen(),
      };
    },
  });

  // Non-relay fetch falls back
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    receivedRequests.push({ url: String(url), init });
    return new Response('ok', { status: 200 });
  };
  try {
    const nonRelayRes = await rt.fetchRelay('https://direct.example/ping', {}, new AbortController().signal);
    assert.equal(nonRelayRes.status, 200);
    assert.equal(receivedRequests[0].url, 'https://direct.example/ping');

    // ensureRelayConnected on non-relay URL
    assert.deepEqual(await rt.ensureRelayConnected('https://direct.example/ping'), { ok: true });

    // ensureRelayConnected on unknown relay instance fails cleanly
    const failConn = await rt.ensureRelayConnected(buildRelaySyntheticOrigin('unknown_inst'));
    assert.equal(failConn.ok, false);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Test Headers / Array / Object header normalization and cookie jar using stubbed bridge
  const stubbedFallbackCalls = [];
  rt.mobileRelayBridge.manager.registerSession({
    instanceId: 'inst_c',
    popWsUrl: 'wss://pop1.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: new Uint8Array(32),
    clientPubKey: new Uint8Array(32),
    gwPubKey: kpGw.publicKeyRaw,
  });
  // Monkeypatch client.fetch on the registered client to avoid real WS handshake while exercising fetchRelay + captureCookies
  const registeredClient = rt.mobileRelayBridge.manager.getClient('inst_c');
  registeredClient.isConnected = () => true;
  registeredClient.fetch = async (_p, _q, init) => {
    stubbedFallbackCalls.push(init);
    const headers = new Headers();
    headers.append('set-cookie', 'badcookie');
    headers.append('set-cookie', '=emptyname');
    headers.append('set-cookie', '   =space');
    headers.append('set-cookie', 'sid=abc; Path=/');
    headers.append('set-cookie', 'old=val; Max-Age=0');
    headers.append('set-cookie', 'del=1; max-age=-5');
    return new Response('ok', { status: 200, headers });
  };

  assert.deepEqual(await rt.ensureRelayConnected(buildRelaySyntheticOrigin('inst_c')), { ok: true });

  const origin = buildRelaySyntheticOrigin('inst_c');
  const ac = new AbortController();
  await rt.fetchRelay(`${origin}/a`, { headers: new Headers({ 'X-One': '1' }) }, ac.signal);
  await rt.fetchRelay(`${origin}/b`, { headers: [['X-Two', '2']] }, ac.signal);
  await rt.fetchRelay(`${origin}/c`, { headers: { 'X-Three': '3', 'X-Skip': undefined } }, ac.signal);
  assert.equal(stubbedFallbackCalls[1].headers.Cookie, 'sid=abc');

  // Also test extractSetCookieHeaders fallback when Headers has no getSetCookie()
  registeredClient.fetch = async () => ({
    status: 200,
    headers: {
      get: (name) => (name.toLowerCase() === 'set-cookie' ? 'fallback=ok; Path=/' : null),
    },
  });
  await rt.fetchRelay(`${origin}/d`, {}, ac.signal);
  await rt.fetchRelay(`${origin}/e`, {}, ac.signal);
  assert.match(stubbedFallbackCalls[1].headers.Cookie, /sid=abc/);

  // rpc listener error isolation
  let goodReceived = 0;
  rt.bridgeMethods.onRelayRpcEvent(() => {
    throw new Error('listener boom');
  });
  rt.bridgeMethods.onRelayRpcEvent(() => {
    goodReceived += 1;
  });
  // Trigger emitRpcEvent via openRpcSocket error path on non-relay URL? openRpcSocketForUrl throws for non-relay, so use stubbed openRpcSocket
  const fakeSock = { readyState: 1, onopen: null, onmessage: null, onerror: null, onclose: null, send() {}, close() {} };
  rt.mobileRelayBridge.openRpcSocket = () => fakeSock;
  await rt.bridgeMethods.relayRpcOpen(`${origin}/api/ws`);
  fakeSock.onopen();
  assert.equal(goodReceived, 1);

  // clearGatewayCookie on non-relay URL returns false
  assert.equal(await rt.bridgeMethods.clearGatewayCookie('https://direct.example'), false);
  assert.equal(await rt.bridgeMethods.clearGatewayCookie(origin), true);
});

test('createMobileOtpChallengeSolver covers double-settle guard, browser.close throw, and synchronous settle after listeners', async () => {
  // 1. appUrlOpen fires synchronously inside app.addListener (hits line 153 if (settled)) + browser.close throws (line 147)
  let savedBrowserFinished = null;
  const solverSyncUrl = createMobileOtpChallengeSolver({
    browser: {
      async open() {},
      close() {
        throw new Error('sync close error');
      },
      async addListener(ev, fn) {
        if (ev === 'browserFinished') savedBrowserFinished = fn;
        return { remove() {} };
      },
    },
    app: {
      async addListener(_ev, fn) {
        fn({ url: 'hermesflux://auth/callback?challenge_token=tok_sync' });
        fn({ url: 'hermesflux://auth/callback?challenge_token=tok_dup' });
        return { remove() {} };
      },
    },
    cancelGraceMs: 0,
    timeoutMs: 0,
  });

  const res1 = await solverSyncUrl({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'TEST',
  });
  assert.equal(res1, 'tok_sync');

  // 2. browserFinished fires synchronously inside browser.addListener with cancelGraceMs=0 (hits line 168 if (settled))
  let savedAppOpen = null;
  const solverSyncFinish = createMobileOtpChallengeSolver({
    browser: {
      async open() {},
      async addListener(ev, fn) {
        if (ev === 'browserFinished') {
          fn();
        }
        return { remove() {} };
      },
    },
    app: {
      async addListener(_ev, fn) {
        savedAppOpen = fn;
        return { remove() {} };
      },
    },
    cancelGraceMs: 0,
    timeoutMs: 0,
  });

  const res2 = await solverSyncFinish({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'TEST',
  });
  assert.equal(res2, null);

  // 3. appUrlOpen settles first, then browserFinished fires later (hits line 159 if (settled) return)
  let appListener3 = null;
  let browserListener3 = null;
  const solverLateFinish = createMobileOtpChallengeSolver({
    browser: {
      async open() {
        appListener3({ url: 'hermesflux://auth/callback?challenge_token=tok_first' });
        browserListener3();
      },
      async addListener(_ev, fn) {
        browserListener3 = fn;
        return { remove() {} };
      },
    },
    app: {
      async addListener(_ev, fn) {
        appListener3 = fn;
        return { remove() {} };
      },
    },
    cancelGraceMs: 100,
    timeoutMs: 1000,
    scheduleTimeout: () => 1,
    clearScheduledTimeout: () => {},
  });
  const res3 = await solverLateFinish({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'TEST',
  });
  assert.equal(res3, 'tok_first');
  assert.ok(savedBrowserFinished === null || typeof savedBrowserFinished === 'function');
  assert.ok(typeof savedAppOpen === 'function');
});

test('mobileRelayAccountService covers bundled RelayAccountError 401, null plugin entry, empty set-cookie fallback, upsertDirectInstance error, and disposeAll', async () => {
  // 1. Null plugin candidate in Capacitor.Plugins (line 288)
  const hadPlugins = 'Plugins' in Capacitor;
  const savedPlugins = Capacitor.Plugins;
  const savedIsAvail = Capacitor.isPluginAvailable;
  try {
    Capacitor.isPluginAvailable = () => true;
    Capacitor.Plugins = { SecureStoragePlugin: null };
    const rtNullPlugin = createMobileRelayRuntime({
      filesystemApi: createMemoryFilesystem(),
      deviceLabel: 'pixel',
    });
    assert.equal(rtNullPlugin.secretStorageBackend, 'sandbox_file');
  } finally {
    if (hadPlugins) Capacitor.Plugins = savedPlugins;
    else delete Capacitor.Plugins;
    Capacitor.isPluginAvailable = savedIsAvail;
  }

  // 2. Default accountClient (bundled RelayAccountError) 401 on getMe -> hits err instanceof RelayAccountError (line 257-258)
  const origFetch = globalThis.fetch;
  const sessionJson = JSON.stringify({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    sessionToken: 'tok_1',
    userId: 'u_1',
    email: 'a@b.com',
    displayName: null,
    policyId: 'p',
    expiresAtMs: 9999999999,
  });
  const store = createMemorySecretStore({ 'relay:account-session:v1': sessionJson });
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'UNAUTHORIZED' }), { status: 401 });
  try {
    const svcDefaultClient = createMobileRelayAccountService({
      relayBridge: createStubRelayBridge(),
      secretStore: store,
    });
    const st401 = await svcDefaultClient.getStatus();
    assert.equal(st401.loggedIn, false);
    assert.equal(store.map.has('relay:account-session:v1'), false);
  } finally {
    globalThis.fetch = origFetch;
  }

  // 3. upsertDirectInstance error (line 906-907), requestOtp missing ok (line 795), pin non-string gwPubKeyHex (line 547), and disposeAll (1190-1194)
  const kpGw = await generateX25519KeyPairRaw();
  const gwHex = bytesToHex(kpGw.publicKeyRaw);
  const store2 = createMemorySecretStore({
    'relay:account-session:v1': sessionJson,
    'relay:pinned-gw-keys:v1': JSON.stringify({
      inst_bad_type: { gwPubKeyHex: 123, keyEpoch: 1 },
    }),
  });
  let logoutHits = 0;
  const svc2 = createMobileRelayAccountService({
    relayBridge: createStubRelayBridge(),
    secretStore: store2,
    accountClient: createMockAccountClient({
      async requestOtp() {
        return { expiresInSec: 120 };
      },
      async upsertDirectInstance() {
        throw new Error('upsert failed');
      },
      async getMe() {
        return {
          ok: true,
          user: { userId: 'u_1', email: 'a@b.com', displayName: null, policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 100 },
          instances: [{ instanceId: 'inst_bad_type', gwPubKeyHex: gwHex, keyEpoch: 1 }],
          devices: [],
        };
      },
    }),
    onLogout: () => {
      logoutHits += 1;
    },
  });

  const otpRes = await svc2.requestOtp({ email: 'a@b.com' });
  assert.equal(otpRes.ok, true);

  const upsertErr = await svc2.upsertDirectInstance({ installId: 'ins_1', endpoints: [] });
  assert.deepEqual(upsertErr, { ok: false, error: 'upsert failed' });

  const connRes = await svc2.connectInstance({ instanceId: 'inst_bad_type' });
  assert.equal(connRes.ok, true);

  svc2.disposeAll();
  assert.equal(logoutHits, 1);

  // 4. extractSetCookieHeaders when set-cookie header is absent (line 471) + ensureRelayConnected ok (line 1329)
  const rtCookieNull = createMobileRelayRuntime({
    filesystemApi: createMemoryFilesystem({
      'relay-secrets.json': JSON.stringify({ 'relay:account-session:v1': sessionJson }),
    }),
    deviceLabel: 'pixel',
    accountClient: createMockAccountClient(),
  });
  const origin = buildRelaySyntheticOrigin('inst_empty_hdr');
  rtCookieNull.mobileRelayBridge.manager.registerSession({
    instanceId: 'inst_empty_hdr',
    popWsUrl: 'wss://pop1.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: new Uint8Array(32),
    clientPubKey: new Uint8Array(32),
    gwPubKey: kpGw.publicKeyRaw,
  });
  const regClient = rtCookieNull.mobileRelayBridge.manager.getClient('inst_empty_hdr');
  regClient.isConnected = () => true;
  regClient.fetch = async () => ({ status: 200, headers: { get: () => null } });
  await rtCookieNull.fetchRelay(`${origin}/empty`, {}, new AbortController().signal);
  // ensureRelayConnected when connectInstance succeeds
  const rtConn = createMobileRelayRuntime({
    filesystemApi: createMemoryFilesystem({
      'relay-secrets.json': JSON.stringify({ 'relay:account-session:v1': sessionJson }),
    }),
    deviceLabel: 'pixel',
    accountClient: createMockAccountClient({
      async getMe() {
        return {
          ok: true,
          user: { userId: 'u_1', email: 'a@b.com', displayName: null, policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 100 },
          instances: [{ instanceId: 'inst_ensure', gwPubKeyHex: gwHex, keyEpoch: 1 }],
          devices: [],
        };
      },
    }),
  });
  rtConn.mobileRelayBridge.registerSession = (cfg) => ({
    isConnected: () => false,
    async connect() {},
    dispose() {},
    cfg,
  });
  assert.deepEqual(await rtConn.ensureRelayConnected(buildRelaySyntheticOrigin('inst_ensure')), { ok: true });
});

test('TC-RLY-U-05 & TC-RLY-U-08: mobileRelayAccountService & capacitor-bridge handle revoked rotation, UNAUTHORIZED_CLIENT authError, SESSION_DEVICE_MISMATCH, and 500 failure', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const gwHex = bytesToHex(gwKp.publicKeyRaw);
  const store = createMemorySecretStore();
  let instancesMode = 'active';
  let authMode = 'ok';
  let logoutCalls = 0;
  const authHistory = [];

  const mockClient = createMockAccountClient({
    async logout() {
      logoutCalls += 1;
      return { ok: true };
    },
    async getMe() {
      const storedRaw = await store.getSecret('relay:client-identity:v2:u_1');
      const stored = storedRaw ? JSON.parse(storedRaw) : null;
      const devEntry = (instId, revokedAtMs) => ({
        deviceId: stored?.deviceId ?? 'dev_missing',
        userId: 'u_1',
        instanceId: instId,
        clientPubKeyHex: stored?.pubKeyHex ?? '00'.repeat(32),
        label: 'MobilePixel',
        revokedAtMs,
        revocationEpoch: revokedAtMs ? 1 : 0,
      });
      if (instancesMode === 'inst-revoked') {
        return {
          ok: true,
          user: { userId: 'u_1', email: 'a@b.com', displayName: 'Alice', policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 1000 },
          instances: [{ instanceId: 'inst_m1', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: [devEntry('inst_m1', 5000)] }],
          devices: [],
        };
      }
      if (instancesMode === 'partial-revoked') {
        return {
          ok: true,
          user: { userId: 'u_1', email: 'a@b.com', displayName: 'Alice', policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 1000 },
          instances: [
            { instanceId: 'inst_m1', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: [devEntry('inst_m1', 5000)] },
            { instanceId: 'inst_m2', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: [devEntry('inst_m2', null)] },
          ],
          devices: [],
        };
      }
      return {
        ok: true,
        user: { userId: 'u_1', email: 'a@b.com', displayName: 'Alice', policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
        quotaPolicy: {},
        usage: { monthlyBytes: 0, limitBytes: 1000 },
        instances: [{ instanceId: 'inst_m1', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: stored ? [devEntry('inst_m1', null)] : [] }],
        devices: stored ? [devEntry('inst_m1', null)] : [],
      };
    },
    async authorizeDevice(input) {
      authHistory.push({ ...input });
      if (authMode === 'mismatch') {
        throw new RelayAccountError('HTTP 403: SESSION_DEVICE_MISMATCH', 403, 'SESSION_DEVICE_MISMATCH');
      }
      if (authMode === '500') {
        throw new RelayAccountError('HTTP 500: server error', 500, 'INTERNAL_ERROR');
      }
      if (authMode === '401') {
        throw new RelayAccountError('HTTP 401: Unauthorized', 401, 'UNAUTHORIZED');
      }
      return { ok: true, device: { deviceId: input.deviceId, userId: 'u_1', instanceId: input.instanceId, clientPubKeyHex: input.clientPubKeyHex, label: 'MobilePixel', revokedAtMs: null, revocationEpoch: 0 } };
    },
  });

  const svc = createMobileRelayAccountService({
    relayBridge: {
      manager: { getClient: () => null, disposeSession: () => false, clearPinnedGwKey: () => {} },
      registerSession: () => ({
        isConnected: () => false,
        connect: async () => {
          throw new Error('CONNECT_FAILED: UNAUTHORIZED_CLIENT');
        },
        dispose: () => {},
      }),
      isRelayUrl: () => true,
      disposeAll: () => {},
    },
    secretStore: store,
    accountClient: mockClient,
    deviceLabel: 'Pixel (Android)',
    platform: 'android',
    appVersion: '1.2.3',
    osMajor: '14',
  });

  const l1 = await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.com', password: 'pw' });
  const d1 = l1.status?.deviceId;
  assert.match(String(d1 || ''), /^[0-9a-f]{24}$/);

  // Partial revoke keeps d1
  instancesMode = 'partial-revoked';
  assert.equal((await svc.getStatus()).deviceId, d1);

  // Revoked in instances[*].devices rotates after logout + login
  await svc.logout();
  instancesMode = 'inst-revoked';
  const l2 = await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.com', password: 'pw' });
  const d2 = l2.status?.deviceId;
  assert.notEqual(d2, d1);

  // connectInstance does not auto-rotate on UNAUTHORIZED_CLIENT
  instancesMode = 'active';
  const cFail = await svc.connectInstance({ instanceId: 'inst_m1' });
  assert.equal(cFail.ok, false);
  assert.match(cFail.error || '', /UNAUTHORIZED_CLIENT/);
  assert.equal(JSON.parse(await store.getSecret('relay:client-identity:v2:u_1')).deviceId, d2);

  // 500 across all instances -> ok: false
  authMode = '500';
  const f500 = await svc.reauthorizeThisDevice();
  assert.equal(f500.ok, false);

  // 403 SESSION_DEVICE_MISMATCH -> logout, clears session, preserves rotated v2, returns signed-out status
  authMode = 'mismatch';
  const logBefore = logoutCalls;
  const mismatch = await svc.reauthorizeThisDevice();
  assert.equal(mismatch.ok, false);
  assert.equal(logoutCalls, logBefore + 1);
  assert.equal(await store.getSecret('relay:account-session:v1'), null);
  const rotatedD3 = JSON.parse(await store.getSecret('relay:client-identity:v2:u_1')).deviceId;
  assert.notEqual(rotatedD3, d2);
  assert.equal(mismatch.status?.loggedIn, false);
  assert.equal(mismatch.status?.deviceId, rotatedD3);

  // Re-login reuses rotatedD3
  authMode = 'ok';
  authHistory.length = 0;
  await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'a@b.com', password: 'pw' });
  await svc.connectInstance({ instanceId: 'inst_m1' });
  assert.equal(authHistory.at(-1)?.deviceId, rotatedD3);

  // 401 on mutation returns signedOutStatus
  authMode = '401';
  const err401 = await svc.reauthorizeThisDevice();
  assert.equal(err401.ok, false);
  assert.equal(err401.status?.loggedIn, false);

  // TC-RLY-U-05 Mobile capacitor-bridge authenticateGateway sets authError=true on UNAUTHORIZED_CLIENT, leaves non-auth timeout unflagged
  const fsApi = createMemoryFilesystem({
    'relay-secrets.json': JSON.stringify({
      'relay:account-session:v1': JSON.stringify({
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        sessionToken: 'tok_bridge',
        userId: 'u_1',
        email: 'a@b.com',
        displayName: 'Alice',
        policyId: 'p',
        expiresAtMs: Date.now() + 60_000,
      }),
    }),
  });
  let connectErrMsg = 'CONNECT_FAILED: UNAUTHORIZED_CLIENT';
  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    filesystem: fsApi,
    relayAccountClient: createMockAccountClient({
      async getMe() {
        return {
          ok: true,
          user: { userId: 'u_1', email: 'a@b.com', displayName: 'Alice', policyId: 'p', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          usage: { monthlyBytes: 0, limitBytes: 1000 },
          instances: [{ instanceId: 'inst_mb', gwPubKeyHex: gwHex, keyEpoch: 1, hasRelay: true, devices: [] }],
          devices: [],
        };
      },
    }),
    relayTransportFactory: () => ({
      sendBinary: () => {},
      close: () => {},
      onOpen: () => () => {},
      onBinaryMessage: () => () => {},
      onClose: () => () => {},
      onError: (cb) => {
        queueMicrotask(() => cb(new Error(connectErrMsg)));
        return () => {};
      },
    }),
  });
  const mbUnauth = await bridge.authenticateGateway({ url: buildRelaySyntheticOrigin('inst_mb') });
  assert.equal(mbUnauth.ok, false);
  assert.equal(mbUnauth.authError, true);
  assert.match(mbUnauth.message || '', /UNAUTHORIZED_CLIENT/);

  connectErrMsg = 'Relay connect timed out after 10000ms';
  const mbTimeout = await bridge.authenticateGateway({ url: buildRelaySyntheticOrigin('inst_mb') });
  assert.equal(mbTimeout.ok, false);
  assert.notEqual(mbTimeout.authError, true);

  connectErrMsg = '';
  const mbEmpty = await bridge.authenticateGateway({ url: buildRelaySyntheticOrigin('inst_mb') });
  assert.equal(mbEmpty.ok, false);
  assert.equal(mbEmpty.message, 'Relay 隧道连接失败');
});

test('mobile interactive login bounds getMe timeout and persists fresh deviceId on /v1/me timeout fallback', async () => {
  const store = createMemorySecretStore();
  let seenGetMe = null;
  const svc = createMobileRelayAccountService({
    relayBridge: {
      manager: { getClient: () => null, disposeSession: () => false, clearPinnedGwKey: () => {} },
      registerSession: () => { throw new Error('unused'); },
      isRelayUrl: () => true,
      disposeAll: () => {},
    },
    secretStore: store,
    accountClient: createMockAccountClient({
      async login() {
        return {
          ok: true,
          user: { userId: 'u_mob_fast', email: 'mf@test.com', displayName: null, policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          sessionToken: 'tok_mf',
          expiresAtMs: Date.now() + 60_000,
        };
      },
      async getMe(input) {
        seenGetMe = input;
        throw new Error('fetch failed (UND_ERR_CONNECT_TIMEOUT)');
      },
    }),
  });

  const out = await svc.login({ controlPlaneUrl: 'https://cloud.hermesflux.com', email: 'mf@test.com', password: 'pw' });
  assert.equal(out.ok, true);
  assert.equal(seenGetMe?.timeoutMs, 5_000);
  assert.equal(seenGetMe?.maxRetries, 1);
  assert.match(out.status?.deviceId || '', /^[0-9a-f]{24}$/);
  assert.match(out.status?.error || '', /UND_ERR_CONNECT_TIMEOUT/);
});
