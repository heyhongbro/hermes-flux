/**
 * Subtask 1B Round 5 regression tests (Desktop Runtime & Actions) —
 * R4-P1-1 (denied rename & restart+fresh-legacy race never run shell),
 * R4-P1-2 (compiled runtime restart during held inspection/ticket minting never restores legacy),
 * R4-P1-3 (compiled runtime explicit version:null during handshake inspection clears rawVersion & fsRename),
 * R4-P1-7 (loopback create/browse local bridge fallbacks fenced after gateway switch),
 * R4-P2-1 (failed reconnect/401 refresh returns { ok: false }),
 * R4-P2-2 (generic skills action fallback sanitizes wss:// and POSIX paths).
 * (packages/desktop/__tests__/unit/compat-1b-round5-runtime.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '../..');

import { createGatewayCapabilityStore } from '@hermes-flux/core';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createSettingsDataService } from '../../dist/renderer/services/settingsDataService.mjs';
import { createFencedProjectDirectoryWiring } from '../../dist/renderer/services/gatewayProfileStatusHelper.mjs';
import { createSettingsExtensionsActions } from '../../dist/renderer/services/settingsExtensionsActions.mjs';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

function withFakeLocalStorage(gateways, fn) {
  const prevLs = globalThis.localStorage;
  const memLs = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memLs.has(k) ? memLs.get(k) : null),
    setItem: (k, v) => memLs.set(k, String(v)),
    removeItem: (k) => memLs.delete(k),
    clear: () => memLs.clear(),
  };
  memLs.set('hermes_flux_gateways_v1', JSON.stringify(gateways));
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.localStorage = prevLs;
    });
}

function makeBaseSettingsState(overrides = {}) {
  return {
    lang: 'en',
    profileName: 'work',
    settingsScopedProfile: 'work',
    gatewayUrl: 'https://a.example',
    gatewayConnected: true,
    botDrafts: {},
    profiles: [
      { gatewayId: 'gw-a', name: 'work', displayName: 'Work A' },
      { gatewayId: 'gw-a', name: 'default', displayName: 'Default A' },
      { gatewayId: 'gw-b', name: 'default', displayName: 'Default B' },
    ],
    settingsProfiles: { status: 'idle' },
    settingsMcp: { status: 'idle' },
    settingsSkills: { status: 'idle' },
    settingsProviderViews: { status: 'idle' },
    settingsCustomEndpoints: { status: 'idle' },
    settingsSubscriptionCatalog: { status: 'idle' },
    settingsEndpointProfiles: {},
    settingsEndpointFailures: [],
    settingsProviderFailures: [],
    gatewayList: [
      { id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true },
      { id: 'gw-b', name: 'B', url: 'https://b.example', enabled: true },
    ],
    settingsSelectedGatewayId: 'gw-a',
    ...overrides,
  };
}

function loadCompiledDesktopIpc() {
  const handlers = new Map();
  const cjsPath = path.join(desktopDir, 'dist/main/ipc.cjs');
  const prevLoad = Module._load;
  Module._load = function mockLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: {
          handle: (ch, fn) => handlers.set(ch, fn),
          removeHandler: (ch) => handlers.delete(ch),
          on: () => {},
        },
        BrowserWindow: class {},
        shell: {},
        dialog: {},
        app: { getPath: () => '', isPackaged: false },
        clipboard: {},
        protocol: { handle: () => {} },
        safeStorage: { isEncryptionAvailable: () => false },
        net: {},
      };
    }
    return prevLoad.call(this, request, parent, isMain);
  };
  let ipcMod;
  try {
    delete require.cache[cjsPath];
    ipcMod = require(cjsPath);
  } finally {
    Module._load = prevLoad;
  }
  ipcMod.registerIpcHandlers({
    isDestroyed: () => false,
    isFullScreen: () => false,
    isMaximized: () => false,
    on: () => {},
    webContents: { send: () => {}, isDestroyed: () => false },
  });
  return {
    authenticateGateway: (opts) => handlers.get('gateway:authenticate')({}, opts),
    httpProxy: (opts) => handlers.get('gateway:http-proxy')({}, opts),
  };
}

function createFakeSocketFactory() {
  const sockets = [];
  const factory = (url) => {
    const s = {
      url,
      readyState: 0,
      closed: false,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      sent: [],
      send(raw) {
        this.sent.push(raw);
        try {
          const msg = JSON.parse(raw);
          if (msg.method === 'ping' && msg.id != null) {
            queueMicrotask(() => {
              this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }) });
            });
          }
        } catch {
          // ignore
        }
      },
      close(code = 1000, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      triggerOpen() {
        this.readyState = 1;
        this.onopen?.({});
      },
      triggerClose(code, reason = '') {
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    sockets.push(s);
    return s;
  };
  return { sockets, factory };
}

test('R4-P1-1: denied same-turn status race and restart+fresh-legacy race MUST never invoke shell.exec', async () => {
  await withFakeLocalStorage(
    [{ id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true }],
    async () => {
      // Subcase A: start rename and same-profile refresh together; 1st status=0.22.5, 2nd status=0.22.5 + fs_rename:false in same turn
      {
        const store = createGatewayCapabilityStore();
        let statusCalls = 0;
        const statusGate1 = createDeferred();
        const statusGate2 = createDeferred();
        let shellCalls = 0;

        const slotA = {
          gatewayId: 'gw-a',
          config: { id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true },
          activeEndpointUrl: 'https://a.example',
          activeRouteKind: 'direct',
          connected: true,
          capabilityStore: store,
          client: {
            request: async (method) => {
              if (method === 'shell.exec') {
                shellCalls += 1;
                return { code: 0 };
              }
              return {};
            },
          },
          restProxy: async (req) => {
            if (req.path === '/api/status') {
              statusCalls += 1;
              if (statusCalls === 1) return await statusGate1.promise;
              return await statusGate2.promise;
            }
            return { ok: true };
          },
        };

        const state = makeBaseSettingsState();
        const svc = createSettingsDataService({
          getState: () => state,
          getGatewaySlot: (id) => (id === 'gw-a' ? slotA : undefined),
          getGatewayClient: () => slotA.client,
          getEffectiveUrl: (u) => u,
          render: () => {},
          t: (k) => k,
        });
        const actions = svc.createSettingsActions();

        const renamePromise = actions.onRenameProjectDirectory('/srv/old', 'new');
        const refreshPromise = actions.onRefreshProjectDirectoryCapability({
          gatewayId: 'gw-a',
          profile: 'work',
        });

        // Resolve both in the same turn: first grants legacy, second explicitly denies fs_rename:false
        statusGate1.resolve({ auth_required: true, version: '0.22.5', install_id: 'inst-a' });
        statusGate2.resolve({
          auth_required: true,
          version: '0.22.5',
          install_id: 'inst-a',
          fs_rename: false,
        });

        const [renameRes, refreshRes] = await Promise.all([renamePromise, refreshPromise]);
        assert.equal(refreshRes.ok, true);
        assert.equal(store.getProfileCapabilities('gw-a', 'work').fsRename, 'denied');
        assert.equal(renameRes.ok, false, 'denied rename must NOT succeed');
        assert.equal(shellCalls, 0, 'denied rename must invoke 0 shell.exec calls');
      }

      // Subcase B: start rename while unknown; mid-flight restart + fresh legacy state arrive before old status returns
      {
        const store = createGatewayCapabilityStore();
        const oldStatusGate = createDeferred();
        let shellCalls = 0;

        const slotA = {
          gatewayId: 'gw-a',
          config: { id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true },
          activeEndpointUrl: 'https://a.example',
          activeRouteKind: 'direct',
          connected: true,
          capabilityStore: store,
          client: {
            request: async (method) => {
              if (method === 'shell.exec') {
                shellCalls += 1;
                return { code: 0 };
              }
              return {};
            },
          },
          restProxy: async (req) => {
            if (req.path === '/api/status') {
              return await oldStatusGate.promise;
            }
            return { ok: true };
          },
        };

        const state = makeBaseSettingsState();
        const svc = createSettingsDataService({
          getState: () => state,
          getGatewaySlot: (id) => (id === 'gw-a' ? slotA : undefined),
          getGatewayClient: () => slotA.client,
          getEffectiveUrl: (u) => u,
          render: () => {},
          t: (k) => k,
        });
        const actions = svc.createSettingsActions();

        const renamePromise = actions.onRenameProjectDirectory('/srv/old', 'new');
        await flushMicrotasks(4);

        // Restart occurs and fresh legacy status lands on the new generation before old status finishes
        store.recordGatewayRestartCompleted('gw-a');
        store.applyStatusSnapshot('gw-a', {
          verified: true,
          rawVersion: '0.22.5',
          installId: 'inst-a-new',
          profile: 'work',
        });

        // Old status now resolves with a rejected fence
        oldStatusGate.resolve({ auth_required: true, version: '0.22.5', install_id: 'inst-a-old' });
        const renameRes = await renamePromise;

        assert.equal(renameRes.ok, false, 'stale-fence status result must abort rename');
        assert.equal(shellCalls, 0, 'rejected-fence rename must invoke 0 shell.exec calls');
      }
    },
  );
});

test('R4-P1-2 (Compiled Runtime): runtime.recordGatewayRestartCompleted during held inspection or held ticket minting never restores 0.22.5 legacy', async () => {
  const origFetch = globalThis.fetch;
  try {
    for (const holdPhase of ['inspection', 'ticket']) {
      const ipc = loadCompiledDesktopIpc();
      const { sockets, factory } = createFakeSocketFactory();
      const inspectGate = createDeferred();
      const ticketGate = createDeferred();
      let statusCalls = 0;
      let ticketMints = 0;

      globalThis.fetch = async (input) => {
        const url = typeof input === 'string' ? input : input.url;
        if (url.endsWith('/api/status')) {
          statusCalls += 1;
          if (statusCalls >= 3 && holdPhase === 'inspection') {
            await inspectGate.promise;
          }
          return new Response(
            JSON.stringify({ auth_required: true, version: '0.22.5', install_id: 'inst-0225' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.endsWith('/auth/password-login')) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s1; Path=/' },
          });
        }
        if (url.endsWith('/api/auth/ws-ticket')) {
          ticketMints += 1;
          if (ticketMints === 2 && holdPhase === 'ticket') {
            await ticketGate.promise;
          }
          return new Response(JSON.stringify({ ticket: `t-${ticketMints}` }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('{}', { status: 404 });
      };

      const runtime = createMultiGatewayRuntime({
        getDesktopApi: () => ipc,
        resolvePassword: async () => 'secret',
        socketFactory: factory,
        enableHeartbeat: false,
        enableLifecycleWake: false,
      });

      try {
        runtime.syncGateways([
          {
            id: 'gw-rt-p1-2',
            name: 'LegacyRT',
            url: 'https://legacy-rt.example',
            username: 'u',
            enabled: true,
          },
        ]);
        await runtime.connectGateway('gw-rt-p1-2');
        const slot = runtime.getSlot('gw-rt-p1-2');
        assert.equal(slot.capabilityStore.getProfileCapabilities('gw-rt-p1-2', 'default').fsRename, 'legacy');
        assert.equal(sockets.length, 1);

        sockets[0].triggerClose(1006, '');
        await flushMicrotasks(12);

        runtime.recordGatewayRestartCompleted('gw-rt-p1-2');
        if (holdPhase === 'inspection') {
          inspectGate.resolve();
        } else {
          ticketGate.resolve();
        }
        await flushMicrotasks(24);

        assert.equal(sockets.length, 2);
        sockets[1].triggerOpen();
        await flushMicrotasks(24);

        const prof = slot.capabilityStore.getProfile('gw-rt-p1-2');
        assert.equal(slot.connected, true);
        assert.equal(prof.rawVersion, null, `${holdPhase}: restart during retry must NOT restore 0.22.5`);
        assert.equal(
          slot.capabilityStore.getProfileCapabilities('gw-rt-p1-2', 'default').fsRename,
          'unknown',
          `${holdPhase}: restart during retry must leave fsRename unknown`,
        );
      } finally {
        runtime.dispose();
      }
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('R4-P1-3: explicit version:null during handshake inspection suppresses 0.22.5 cache reuse and leaves rawVersion null & fsRename unknown', async () => {
  const origFetch = globalThis.fetch;
  const ipc = loadCompiledDesktopIpc();
  const { sockets, factory } = createFakeSocketFactory();
  let statusCalls = 0;
  let passwordLogins = 0;
  let ticketMints = 0;

  globalThis.fetch = async (input) => {
    const url = typeof input === 'string' ? input : input.url;
    if (url.endsWith('/api/status')) {
      statusCalls += 1;
      if (statusCalls <= 2) {
        return new Response(
          JSON.stringify({ auth_required: true, version: '0.22.5', install_id: 'inst-0225' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      // Handshake inspection returns explicit version: null (non-credible minimal payload)
      return new Response(
        JSON.stringify({ auth_required: true, version: null }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/auth/password-login')) {
      passwordLogins += 1;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s1; Path=/' },
      });
    }
    if (url.endsWith('/api/auth/ws-ticket')) {
      ticketMints += 1;
      return new Response(JSON.stringify({ ticket: `tk-${ticketMints}` }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ipc,
    resolvePassword: async () => 'secret',
    socketFactory: factory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw-rt-p1-3',
        name: 'NullInspect',
        url: 'https://null-inspect.example',
        username: 'u',
        enabled: true,
      },
    ]);
    await runtime.connectGateway('gw-rt-p1-3');
    const slot = runtime.getSlot('gw-rt-p1-3');
    assert.equal(slot.capabilityStore.getProfileCapabilities('gw-rt-p1-3', 'default').fsRename, 'legacy');

    sockets[0].triggerClose(1006, '');
    await flushMicrotasks(24);
    assert.equal(sockets.length, 2);
    sockets[1].triggerOpen();
    await flushMicrotasks(24);

    assert.equal(passwordLogins, 1);
    assert.equal(ticketMints, 2);
    assert.equal(slot.connected, true);
    assert.equal(
      slot.capabilityStore.getProfile('gw-rt-p1-3').rawVersion,
      null,
      'explicit version:null during handshake inspection must clear rawVersion to null',
    );
    assert.equal(
      slot.capabilityStore.getProfileCapabilities('gw-rt-p1-3', 'default').fsRename,
      'unknown',
      'explicit version:null during handshake inspection must leave fsRename unknown',
    );
  } finally {
    runtime.dispose();
    globalThis.fetch = origFetch;
  }
});

test('R4-P1-7: loopback createDirectory and listDirectory local bridge fallbacks are fenced after switching away from Gateway A to B', async () => {
  await withFakeLocalStorage(
    [
      { id: 'gw-a', name: 'A', url: 'http://127.0.0.1:9119', enabled: true },
      { id: 'gw-b', name: 'B', url: 'https://b.example', enabled: true },
    ],
    async () => {
      const store = createGatewayCapabilityStore();
      const mkdirGate = createDeferred();
      const filesGate = createDeferred();
      let localCreateCalls = 0;
      let localListCalls = 0;

      const slotA = {
        gatewayId: 'gw-a',
        config: { id: 'gw-a', name: 'A', url: 'http://127.0.0.1:9119', enabled: true },
        activeEndpointUrl: 'http://127.0.0.1:9119',
        activeRouteKind: 'direct',
        connected: true,
        capabilityStore: store,
        client: { request: async () => ({}) },
      };
      const slotB = {
        gatewayId: 'gw-b',
        config: { id: 'gw-b', name: 'B', url: 'https://b.example', enabled: true },
        activeEndpointUrl: 'https://b.example',
        activeRouteKind: 'direct',
        connected: true,
        capabilityStore: store,
        client: { request: async () => ({}) },
      };
      store.applyStatusSnapshot('gw-a', { verified: true, rawVersion: '1.1.2', fsRename: true, profile: 'default' });
      store.applyStatusSnapshot('gw-b', { verified: true, rawVersion: '1.1.2', fsRename: true, profile: 'default' });

      const state = makeBaseSettingsState({
        gatewayUrl: 'http://127.0.0.1:9119',
        profileName: 'default',
        settingsScopedProfile: 'default',
        gatewayList: [
          { id: 'gw-a', name: 'A', url: 'http://127.0.0.1:9119', enabled: true },
          { id: 'gw-b', name: 'B', url: 'https://b.example', enabled: true },
        ],
      });

      const desktopApi = {
        httpProxy: async (req) => {
          if (req.path === '/api/files/mkdir') {
            return await mkdirGate.promise;
          }
          if (req.path.startsWith('/api/files')) {
            return await filesGate.promise;
          }
          return { ok: true };
        },
        createDirectory: async (parent, name) => {
          localCreateCalls += 1;
          return { ok: true, path: `${parent}/${name}` };
        },
        listDirectory: async () => {
          localListCalls += 1;
          return [{ name: 'local-leak', path: '/tmp/local-leak', isDirectory: true }];
        },
      };

      const svc = createSettingsDataService({
        getState: () => state,
        getGatewaySlot: (id) => (id === 'gw-a' ? slotA : id === 'gw-b' ? slotB : undefined),
        getGatewayClient: () => (state.settingsSelectedGatewayId === 'gw-a' ? slotA.client : slotB.client),
        getDesktopApi: () => desktopApi,
        getEffectiveUrl: (u) => u,
        render: () => {},
        t: (k) => k,
      });
      const actions = svc.createSettingsActions();

      // Hold A's loopback mkdir and browse, switch to B, then reject A's HTTP requests with 404
      const createPromise = actions.onCreateProjectDirectory('/tmp/work', 'secret-a');
      const browsePromise = actions.onBrowseProjectDirectory('/tmp/work');
      await flushMicrotasks(4);

      actions.onSelectSettingsGateway('gw-b');
      state.settingsSelectedGatewayId = 'gw-b';
      mkdirGate.reject(new Error('HTTP 404 Not Found'));
      filesGate.reject(new Error('HTTP 404 Not Found'));

      const [createRes, browseRes] = await Promise.all([createPromise, browsePromise]);
      assert.equal(createRes.ok, false);
      assert.equal(createRes.error, 'GATEWAY_SWITCHED');
      assert.equal(localCreateCalls, 0, 'loopback createDirectory MUST NOT run after switching to Gateway B');

      assert.equal(browseRes.ok, false);
      assert.equal(browseRes.error, 'GATEWAY_SWITCHED');
      assert.equal(localListCalls, 0, 'loopback listDirectory MUST NOT run after switching to Gateway B');
    },
  );
});

test('R4-P2-1: onReauthenticateProjectDirectoryGateway returns { ok: false } when reconnect returns false or status refresh fails with 401', async () => {
  const store = createGatewayCapabilityStore();
  let reconnectResult = false;
  let statusReject = true;
  const slot = {
    gatewayId: 'gw-reauth',
    config: { id: 'gw-reauth', name: 'Reauth', url: 'https://reauth.example', enabled: true },
    activeEndpointUrl: 'https://reauth.example',
    activeRouteKind: 'direct',
    connected: false,
    capabilityStore: store,
    client: null,
    restProxy: async () => {
      if (statusReject) throw new Error('HTTP 401 Unauthorized');
      return { auth_required: true, version: '1.1.2', fs_rename: true, install_id: 'inst-reauth' };
    },
  };

  const wiring = createFencedProjectDirectoryWiring({
    getState: () => ({
      gatewayUrl: 'https://reauth.example',
      gatewayConnected: false,
      profileName: 'default',
    }),
    resolveSelectedGatewayId: () => 'gw-reauth',
    resolveTargetProfile: () => 'default',
    getGatewaySlot: () => slot,
    getGatewayClient: () => null,
    getGatewayUrl: () => 'https://reauth.example',
    isGatewayConnected: () => false,
    getEffectiveUrl: (u) => u,
    connectGatewayInstance: async () => reconnectResult,
  });

  // Case 1: connectGatewayInstance returns false AND status returns 401
  const res1 = await wiring.onReauthenticateProjectDirectoryGateway({ gatewayId: 'gw-reauth', profile: 'default' });
  assert.equal(res1.ok, false, 'failed reconnect must return { ok: false }');

  // Case 2: connectGatewayInstance succeeds (true), but subsequent /api/status returns 401
  reconnectResult = true;
  statusReject = true;
  const res2 = await wiring.onReauthenticateProjectDirectoryGateway({ gatewayId: 'gw-reauth', profile: 'default' });
  assert.equal(res2.ok, false, '401 status refresh after reconnect must return { ok: false }');

  // Case 3: both succeed -> { ok: true }
  statusReject = false;
  const res3 = await wiring.onReauthenticateProjectDirectoryGateway({ gatewayId: 'gw-reauth', profile: 'default' });
  assert.equal(res3.ok, true);
});

test('R4-P2-2 (Extensions Actions): generic skills search/install fallback sanitizes wss:// URLs and POSIX paths', async () => {
  const rawErr = new Error('Failure at wss://private.example/ws /data/user/0/skills');
  const actions = createSettingsExtensionsActions({
    getGatewayClient: () => ({
      request: async () => {
        throw rawErr;
      },
    }),
    isConnected: () => true,
    getFallbackProfile: () => 'default',
    getActiveBotDetail: () => undefined,
    getSettingsSkills: () => ({ status: 'idle', data: [] }),
    getMcpStatus: () => 'idle',
    getSkillsStatus: () => 'idle',
    getSection: () => 'extensions',
    refreshActiveCapabilities: async () => {},
    loadExtensions: async () => {},
    t: (k) => k,
    describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
    bootLog: { warn: () => {} },
  });

  const searchRes = await actions.onSearchSkillsHub('default', 'demo', 1);
  assert.equal(searchRes.ok, false);
  assert.ok(!searchRes.message.includes('wss://'), `search leaked wss:// in "${searchRes.message}"`);
  assert.ok(!searchRes.message.includes('private.example'), `search leaked host in "${searchRes.message}"`);
  assert.ok(!searchRes.message.includes('/data/user/0/skills'), `search leaked path in "${searchRes.message}"`);

  const installRes = await actions.onInstallSkill('default', 'demo');
  assert.equal(installRes.ok, false);
  assert.ok(!installRes.message.includes('wss://'), `install leaked wss:// in "${installRes.message}"`);
  assert.ok(!installRes.message.includes('private.example'), `install leaked host in "${installRes.message}"`);
  assert.ok(!installRes.message.includes('/data/user/0/skills'), `install leaked path in "${installRes.message}"`);
});
