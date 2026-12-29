/**
 * Subtask 1B Round 2 regression tests — Desktop/Mobile runtime, IPC, Capacitor, settings, restart, MCP (P1-2..P1-6, P1-8, P2-15)
 * (packages/desktop/__tests__/unit/compat-1b-round2-runtime.test.mjs)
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
import { buildSettingsGatewayItems } from '../../dist/renderer/services/settingsGatewayActions.mjs';
import { createSettingsExtensionsActions } from '../../dist/renderer/services/settingsExtensionsActions.mjs';
import { createRendererPluginServices } from '../../dist/renderer/services/pluginUpdateSummaryHelper.mjs';
import { createCapacitorPlatformBridge } from '../../../mobile/dist/capacitor-bridge.mjs';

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
      send() {},
      close(code = 1000, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      emitClose(code, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    sockets.push(s);
    return s;
  };
  return { factory, sockets };
}

test('P1-2: single-candidate authentication preserves full status capabilities on BOTH compiled Desktop IPC and compiled Mobile Capacitor', async () => {
  const prevFetch = globalThis.fetch;
  const fixtures = [
    {
      name: '0.22.5 gated',
      pre: { auth_required: true, version: '0.22.5' },
      post: { auth_required: true, version: '0.22.5', install_id: 'inst-0225' },
      expectFs: 'legacy',
      expectConfigUnset: null,
      expectImport: 'unknown',
    },
    {
      name: '1.0.7 gated',
      pre: { auth_required: true, version: '1.0.7' },
      post: { auth_required: true, version: '1.0.7', install_id: 'inst-107', fs_rename: true, config_unset: ['model'] },
      expectFs: 'supported',
      expectConfigUnset: ['model'],
      expectImport: 'unknown',
    },
    {
      name: '1.1.2 gated',
      pre: { auth_required: true, version: '1.1.2' },
      post: {
        auth_required: true,
        version: '1.1.2',
        install_id: 'inst-112',
        fs_rename: true,
        config_unset: ['model', 'terminal'],
        profile_import: true,
      },
      expectFs: 'supported',
      expectConfigUnset: ['model', 'terminal'],
      expectImport: 'supported',
    },
  ];

  try {
    const bridges = [
      { label: 'desktop-ipc', create: () => loadCompiledDesktopIpc() },
      {
        label: 'mobile-capacitor',
        create: () => createCapacitorPlatformBridge({ platform: 'android', isPluginAvailable: () => false }),
      },
    ];

    for (const b of bridges) {
      for (const fx of fixtures) {
        let loggedIn = false;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
            const isAuthed = loggedIn || cookie.includes('sid=ok');
            return new Response(JSON.stringify(isAuthed ? fx.post : fx.pre), { status: 200 });
          }
          if (u.endsWith('/auth/password-login')) {
            loggedIn = true;
            return new Response('', { status: 200, headers: { 'set-cookie': 'sid=ok; Path=/' } });
          }
          if (u.endsWith('/api/auth/ws-ticket')) {
            return new Response(JSON.stringify({ ticket: 'tk-single' }), { status: 200 });
          }
          return new Response('not found', { status: 404 });
        };

        const bridge = b.create();
        const { factory } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridge,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-${b.label}-${fx.name}`;
        runtime.syncGateways([
          {
            id: gwId,
            name: fx.name,
            url: `https://${gwId.replace(/[^a-z0-9-]/g, '-')}.example`,
            username: 'alice',
            enabled: true,
          },
        ]);
        await runtime.connectGateway(gwId);
        const cap = runtime.getSlot(gwId).capabilityStore.getProfile(gwId);
        const prof = runtime.getSlot(gwId).capabilityStore.getProfileCapabilities(gwId, 'default');
        assert.equal(cap.statusVerified, true, `${b.label} ${fx.name}: statusVerified`);
        assert.equal(cap.auth.required, true, `${b.label} ${fx.name}: authRequired`);
        assert.equal(prof.fsRename, fx.expectFs, `${b.label} ${fx.name}: fsRename`);
        assert.deepEqual(prof.configUnsetPaths, fx.expectConfigUnset, `${b.label} ${fx.name}: configUnset`);
        assert.equal(cap.features.profileImport, fx.expectImport, `${b.label} ${fx.name}: profileImport`);
        runtime.dispose();
      }
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('P1-5: production createMultiGatewayRuntime + compiled IPC caps gated 1006 retries to <= 1 ticket refresh with zero extra password logins and latches 403/4403 across wakeSlot', async (t) => {
  const prevFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let passwordLogins = 0;
    let ticketMints = 0;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
        return new Response(
          JSON.stringify(
            cookie.includes('sid=ok')
              ? { auth_required: true, version: '1.1.2', install_id: 'inst-gated', fs_rename: true }
              : { auth_required: true, version: '1.1.2' },
          ),
          { status: 200 },
        );
      }
      if (u.endsWith('/auth/password-login')) {
        passwordLogins += 1;
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=ok; Path=/' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        ticketMints += 1;
        return new Response(JSON.stringify({ ticket: `tk-${ticketMints}` }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const ipc = loadCompiledDesktopIpc();
    const { factory, sockets } = createFakeSocketFactory();
    const runtime = createMultiGatewayRuntime({
      getDesktopApi: () => ipc,
      resolvePassword: async () => 'secret',
      socketFactory: factory,
      enableHeartbeat: false,
      enableLifecycleWake: false,
    });
    runtime.syncGateways([
      { id: 'gw-gated', name: 'Gated', url: 'https://gated-p15.example', username: 'u', enabled: true },
    ]);
    await runtime.connectGateway('gw-gated');
    assert.equal(sockets.length, 1);
    assert.equal(passwordLogins, 1);
    assert.equal(ticketMints, 1);

    // 1st pre-open 1006 -> should refresh ONLY ws-ticket once (NO second password-login!)
    sockets[0].emitClose(1006, '');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(5_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(passwordLogins, 1, 'must NOT repeat POST /auth/password-login on gated ticket refresh');
    assert.equal(ticketMints, 2, 'must refresh ws-ticket exactly once');
    assert.equal(sockets.length, 2, 'must open at most 1 retry socket');

    // 2nd pre-open 1006 after brand-new HTTP 200 ticket while GET /api/status stays 200 -> latches WS_ORIGIN_REJECTED (VPS-1B-06 Path A2)
    sockets[1].emitClose(1006, '');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(30_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(passwordLogins, 1, 'must NOT re-run password login after retry exhaustion');
    assert.equal(sockets.length, 2, 'must NOT open a 3rd socket after retry exhaustion');
    assert.equal(
      runtime.getSlot('gw-gated').handshakeRejection?.diagnosticCode,
      'WS_ORIGIN_REJECTED',
    );

    // wakeSlot('online') must remain latched
    await runtime.wakeSlot('gw-gated', 'online');
    t.mock.timers.tick(30_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(sockets.length, 2);

    runtime.dispose();
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = prevFetch;
  }
});

test('P1-3 & P1-4: named profile negotiates via /api/status?profile=work and switching gateway during in-flight 501 never mutates Gateway B', async () => {
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-a', { verified: true, rawVersion: '1.1.2', fsRename: true, profile: 'work' });
  store.applyStatusSnapshot('gw-b', { verified: true, rawVersion: '1.1.2', fsRename: true, profile: 'work' });

  let selectedGwId = 'gw-a';
  let resolveRenameA;
  const statusUrls = [];
  const slotMap = {
    'gw-a': {
      gatewayId: 'gw-a',
      connected: true,
      config: { id: 'gw-a', name: 'A', url: 'https://a.example' },
      capabilityStore: store,
      restProxy: async (req) => {
        if (req.path === '/api/status') {
          statusUrls.push(`${req.path}?profile=${req.params?.profile ?? ''}`);
          return { auth_required: false, version: '0.22.5' };
        }
        return {};
      },
    },
    'gw-b': {
      gatewayId: 'gw-b',
      connected: true,
      config: { id: 'gw-b', name: 'B', url: 'https://b.example' },
      capabilityStore: store,
      restProxy: async () => ({ auth_required: false, version: '1.1.2', fs_rename: true }),
    },
  };

  const prevLs = globalThis.localStorage;
  const memLs = new Map();
  globalThis.localStorage = {
    getItem: (k) => (memLs.has(k) ? memLs.get(k) : null),
    setItem: (k, v) => memLs.set(k, String(v)),
    removeItem: (k) => memLs.delete(k),
    clear: () => memLs.clear(),
  };
  memLs.set(
    'hermes_flux_gateways_v1',
    JSON.stringify([
      { id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true },
      { id: 'gw-b', name: 'B', url: 'https://b.example', enabled: true },
    ]),
  );
  try {
  const state = {
    lang: 'en',
    profileName: 'default',
    settingsScopedProfile: 'work',
    gatewayUrl: 'https://a.example',
    gatewayConnected: true,
    botDrafts: {},
    profiles: [
      { gatewayId: 'gw-a', name: 'work', displayName: 'Work A' },
      { gatewayId: 'gw-b', name: 'work', displayName: 'Work B' },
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
  };

  const desktopApi = {
    httpProxy: async (opts) => {
      if (opts.path === '/api/fs/rename') {
        return await new Promise((_resolve, reject) => {
          resolveRenameA = () => reject(new Error('HTTP 501 {"code":"atomic_rename_unsupported"}'));
        });
      }
      if (opts.path === '/api/status') {
        statusUrls.push(`${opts.path}?profile=${opts.params?.profile ?? ''}`);
        return { auth_required: false, version: '0.22.5' };
      }
      return {};
    },
  };

  const svc = createSettingsDataService({
    getState: () => state,
    getGatewayClient: () => null,
    getClientForGateway: () => null,
    getGatewaySlot: (gw) => slotMap[gw || selectedGwId],
    getGatewayUrlForGateway: (gw) => slotMap[gw || selectedGwId]?.config.url || '',
    isGatewayConnected: () => true,
    getDesktopApi: () => desktopApi,
    getEffectiveUrl: (u) => u,
    render: () => {},
    t: (k) => k,
    describeRpcError: (e) => String(e),
    showToast: () => {},
    bootLog: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  });

  const actions = svc.createSettingsActions();
  actions.onSelectSettingsGateway('gw-a');

  // Start rename on A, switch to B, then reject A with 501
  const renamePromise = actions.onRenameProjectDirectory('/srv/old', 'renamed');
  await new Promise((r) => setImmediate(r));
  selectedGwId = 'gw-b';
  actions.onSelectSettingsGateway('gw-b');
  resolveRenameA();
  await renamePromise;

  assert.equal(
    store.getProfileCapabilities('gw-b', 'work').fsRename,
    'supported',
    'Gateway B must NOT be poisoned to denied by Gateway A late 501',
  );
  assert.equal(
    store.getProfileCapabilities('gw-a', 'work').fsRename,
    'denied',
    'Gateway A itself should record denied from its own 501',
  );

  // Named-profile status negotiation for an unknown profile on gw-a must query /api/status?profile=ops
  assert.equal(typeof actions.onRefreshProjectDirectoryCapability, 'function');
  const refreshed = await actions.onRefreshProjectDirectoryCapability({ gatewayId: 'gw-a', profile: 'ops' });
  assert.equal(refreshed.ok, true);
  assert.ok(statusUrls.some((u) => u.includes('profile=ops')));
  assert.equal(store.getProfileCapabilities('gw-a', 'ops').fsRename, 'legacy');
  } finally {
    globalThis.localStorage = prevLs;
  }
});

test('P1-6: buildSettingsGatewayItems projects structured handshakeRejection from pool health', () => {
  const decision = {
    isHandshakeRejection: true,
    cause: 'origin-rejected',
    shouldRetryOnce: false,
    shouldRefreshWsTicket: false,
    shouldStopAutoReconnect: true,
    shouldPromptReLogin: false,
    shouldPromptLaunchToken: false,
    shouldNotSendPasswordLogin: true,
    preserveDrafts: true,
    diagnosticCode: 'WS_ORIGIN_REJECTED',
  };
  const items = buildSettingsGatewayItems({
    configs: [{ id: 'gw-1', name: 'Local', url: 'http://127.0.0.1:9119', enabled: true }],
    state: {
      gatewayConnected: false,
      gatewayConnecting: false,
      connectionAuthError: false,
      gatewayLatencyMs: 0,
      password: '',
      profileName: 'default',
    },
    health: {
      aggregateStatus: 'offline',
      totalCount: 1,
      onlineCount: 0,
      slots: [
        {
          gatewayId: 'gw-1',
          name: 'Local',
          shortLabel: 'Local',
          url: 'http://127.0.0.1:9119',
          status: 'offline',
          connected: false,
          routeKind: 'direct',
          reconnectAttempt: 0,
          authError: false,
          reason: 'WS_ORIGIN_REJECTED',
          handshakeRejection: decision,
        },
      ],
    },
  });
  assert.deepEqual(items[0].handshakeRejection, decision);
});

test('P1-8: createRendererPluginServices direct restart invalidates slot capabilityStore without socket drop', async () => {
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-direct', {
    verified: true,
    rawVersion: '1.1.2',
    installId: 'inst-old',
    fsRename: true,
  });
  const fence = store.captureWriteFence('gw-direct', 'default');
  store.recordProbeResult(fence, {
    capability: 'providerAuthHealth',
    ok: false,
    error: { rpcCode: -32601 },
  });

  const slot = {
    gatewayId: 'gw-direct',
    connected: true,
    activeRouteKind: 'direct',
    activeEndpointUrl: 'http://127.0.0.1:9119',
    capabilityStore: store,
    restProxy: async (req) => {
      if (req.path === '/api/gateway/restart') return { ok: true };
      if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
      if (req.path === '/api/status') {
        return { version: '1.0.7', install_id: 'inst-new', gateway_platforms: { flux_relay: { state: 'connected' } } };
      }
      return {};
    },
  };

  const { pluginUpdateService } = createRendererPluginServices({
    getConfigs: () => [{ id: 'gw-direct', name: 'Direct', url: 'http://127.0.0.1:9119', enabled: true }],
    getSlot: () => slot,
    getClient: () => ({
      request: async () => ({ plugins: [{ name: 'hermes_flux_relay', version: '0.3.2', enabled: true }] }),
    }),
    onStateChange: () => {},
    showToast: () => {},
    t: (k) => k,
  });

  const result = await pluginUpdateService.restartGateway('gw-direct');
  assert.ok(result);
  assert.equal(store.isFenceValid(fence), false, 'direct restart must invalidate prior capability fence');
  assert.equal(store.getProfileCapabilities('gw-direct', 'default').fsRename, 'unknown');
  assert.equal(store.getProfile('gw-direct').features.providerAuthHealth, 'unknown');
});

test('P2-15: onRemoveMcpServer -32601 NEVER returns skillsError or blames skills management RPC', async () => {
  const actions = createSettingsExtensionsActions({
    getGatewayClient: () => ({
      request: async () => {
        const err = new Error('Method not found');
        err.code = -32601;
        throw err;
      },
    }),
    isConnected: () => true,
    getFallbackProfile: () => 'default',
    getActiveBotDetail: () => null,
    getSettingsSkills: () => ({ status: 'idle' }),
    getMcpStatus: () => 'idle',
    getSkillsStatus: () => 'idle',
    getSection: () => 'extensions',
    refreshActiveCapabilities: async () => {},
    loadExtensions: async () => {},
    describeRpcError: () => 'MCP method unavailable',
    t: (k) => k,
    bootLog: { warn: () => {} },
  });

  const res = await actions.onRemoveMcpServer('default', 'github');
  assert.equal(res.ok, false);
  assert.equal(res.skillsError, undefined, 'MCP removal must NEVER attach skillsError');
  assert.equal(res.message, 'MCP method unavailable');
  assert.doesNotMatch(res.message, /skills/i);
});
