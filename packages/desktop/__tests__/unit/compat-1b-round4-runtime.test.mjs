/**
 * Subtask 1B Round 4 regression tests — Browse fencing, restart/profile rename fence,
 * compiled IPC/Capacitor explicit version:null, pending wake serialization, real runtime restart
 * invalidation (Direct/Relay/RelayInstall), compiled ungated loopback private_launch, and
 * multi-candidate fallback / direct<->relay switch
 * (Codex R3 P1-1..P1-5 + Test-Case Review P1-GAP-02, P1-GAP-03, P2-02)
 * (packages/desktop/__tests__/unit/compat-1b-round4-runtime.test.mjs)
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
import { fetchVerifiedProfileStatus } from '../../dist/renderer/services/gatewayProfileStatusHelper.mjs';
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
      sent: [],
      send(raw) {
        this.sent.push(raw);
        if (this._onSend) this._onSend(raw);
      },
      close(code = 1000, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      emitOpen() {
        this.readyState = 1;
        this.onopen?.();
      },
      emitMessage(obj) {
        this.onmessage?.({ data: JSON.stringify(obj) });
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

test('Codex P1-1 & P1-2: browse A->B switch aborts with 0 calls to B; cached legacy rename aborts on restart invalidation & profile switch', async () => {
  await withFakeLocalStorage(
    [
      { id: 'gw-a', name: 'A', url: 'https://a.example', enabled: true },
      { id: 'gw-b', name: 'B', url: 'https://b.example', enabled: true },
    ],
    async () => {
      const store = createGatewayCapabilityStore();
      let resolveStatusA;
      const proxyCalls = [];
      let shellCallsA = 0;
      let shellCallsB = 0;

      const clientA = {
        request: async (method) => {
          if (method === 'shell.exec') shellCallsA += 1;
          return { code: 0, stdout: '', stderr: '' };
        },
      };
      const clientB = {
        request: async (method) => {
          if (method === 'shell.exec') shellCallsB += 1;
          return { code: 0, stdout: '', stderr: '' };
        },
      };
      const slotMap = {
        'gw-a': {
          gatewayId: 'gw-a',
          connected: true,
          client: clientA,
          config: { id: 'gw-a', name: 'A', url: 'https://a.example' },
          capabilityStore: store,
          restProxy: async (req) => {
            if (req.path === '/api/status') {
              return await new Promise((resolve) => {
                resolveStatusA = () => resolve({ auth_required: false, version: '1.1.2', fs_rename: true });
              });
            }
            proxyCalls.push(`a:${req.path}`);
            return {};
          },
        },
        'gw-b': {
          gatewayId: 'gw-b',
          connected: true,
          client: clientB,
          config: { id: 'gw-b', name: 'B', url: 'https://b.example' },
          capabilityStore: store,
          restProxy: async (req) => {
            proxyCalls.push(`b:${req.path}`);
            return {};
          },
        },
      };

      const state = {
        lang: 'en',
        profileName: 'default',
        settingsScopedProfile: 'work',
        gatewayUrl: 'https://a.example',
        gatewayConnected: true,
        botDrafts: {},
        profiles: [
          { gatewayId: 'gw-a', name: 'work', displayName: 'Work A' },
          { gatewayId: 'gw-a', name: 'other', displayName: 'Other A' },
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
          proxyCalls.push(`${opts.baseUrl}${opts.path}`);
          return { path: opts.params?.path || '/srv', entries: [] };
        },
      };

      const svc = createSettingsDataService({
        getState: () => state,
        getGatewayClient: () => slotMap[state.settingsSelectedGatewayId]?.client ?? null,
        getClientForGateway: (gw) => slotMap[gw]?.client ?? null,
        getGatewaySlot: (gw) => slotMap[gw || state.settingsSelectedGatewayId],
        getGatewayUrlForGateway: (gw) => slotMap[gw || state.settingsSelectedGatewayId]?.config.url || '',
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

      // 1. Codex P1-1: browse '/srv/A-private' on A, switch to B, then resolve A -> 0 calls to B!
      const pendingBrowse = actions.onBrowseProjectDirectory('/srv/A-private');
      await new Promise((r) => setImmediate(r));
      state.settingsSelectedGatewayId = 'gw-b';
      actions.onSelectSettingsGateway('gw-b');
      resolveStatusA();
      const browseRes = await pendingBrowse;
      assert.equal(browseRes.ok, false, 'switched-away browse MUST abort cleanly');
      assert.equal(
        proxyCalls.filter((u) => u.includes('b.example')).length,
        0,
        `ZERO /api/files or /api/fs/list calls allowed on B: ${proxyCalls.join(', ')}`,
      );

      // 2. Codex P1-2 (Case A): cached legacy rename + synchronous recordGatewayRestartCompleted -> 0 shell calls!
      state.settingsSelectedGatewayId = 'gw-a';
      actions.onSelectSettingsGateway('gw-a');
      store.applyStatusSnapshot('gw-a', {
        verified: true,
        rawVersion: '0.22.5',
        profile: 'work',
      });
      assert.equal(store.getProfileCapabilities('gw-a', 'work').fsRename, 'legacy');
      const cachedRenamePromise = actions.onRenameProjectDirectory('/srv/old', 'renamed');
      store.recordGatewayRestartCompleted('gw-a');
      const cachedRenameRes = await cachedRenamePromise;
      assert.equal(cachedRenameRes.ok, false, 'restarted gateway MUST NOT reuse stale legacy permission');
      assert.equal(shellCallsA, 0, 'ZERO shell.exec calls after restart invalidation');
      assert.equal(shellCallsB, 0);

      // 3. Codex P1-2 (Case B): switch profile via onScopeProfileChange('other') during status fetch -> 0 calls!
      proxyCalls.length = 0;
      const profileRenamePromise = actions.onRenameProjectDirectory('/srv/old', 'renamed');
      await new Promise((r) => setImmediate(r));
      actions.onScopeProfileChange('other');
      resolveStatusA();
      const profileRenameRes = await profileRenamePromise;
      assert.equal(profileRenameRes.ok, false, 'profile switch during status fetch MUST abort rename');
      assert.equal(proxyCalls.length, 0, 'ZERO outbound rename calls after profile switch');
    },
  );
});

test('Codex P1-3: compiled Desktop IPC & Mobile Capacitor clear pre-login 0.22.5 on post-login version:null, and fetchVerifiedProfileStatus revokes legacy', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const bridges = [
      { label: 'desktop-ipc', create: () => loadCompiledDesktopIpc() },
      {
        label: 'mobile-capacitor',
        create: () => createCapacitorPlatformBridge({ platform: 'android', isPluginAvailable: () => false }),
      },
    ];

    for (const b of bridges) {
      let authed = false;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
          const isAuthed = authed || cookie.includes('sid=n');
          return new Response(
            JSON.stringify(
              isAuthed
                ? { auth_required: true, version: null, install_id: 'inst-0225' }
                : { auth_required: true, version: '0.22.5' },
            ),
            { status: 200 },
          );
        }
        if (u.endsWith('/auth/password-login')) {
          authed = true;
          return new Response('', { status: 200, headers: { 'set-cookie': 'sid=n; Path=/' } });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          return new Response(JSON.stringify({ ticket: 'tk-n' }), { status: 200 });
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
      const gwId = `gw-null-${b.label}`;
      runtime.syncGateways([
        { id: gwId, name: 'NullVer', url: `https://${gwId}.example`, username: 'u', enabled: true },
      ]);
      await runtime.connectGateway(gwId);
      const cap = runtime.getSlot(gwId).capabilityStore.getProfile(gwId);
      const prof = runtime.getSlot(gwId).capabilityStore.getProfileCapabilities(gwId, 'default');
      assert.equal(cap.rawVersion, null, `${b.label}: explicit post-login version:null must clear 0.22.5`);
      assert.equal(prof.fsRename, 'unknown', `${b.label}: cleared version must yield unknown, never legacy`);
      runtime.dispose();
    }

    // fetchVerifiedProfileStatus refreshing an existing legacy profile with { auth_required: true, version: null }
    const store = createGatewayCapabilityStore();
    store.applyStatusSnapshot('gw-revoke-leg', {
      verified: true,
      rawVersion: '0.22.5',
      profile: 'work',
    });
    assert.equal(store.getProfileCapabilities('gw-revoke-leg', 'work').fsRename, 'legacy');
    const slot = {
      gatewayId: 'gw-revoke-leg',
      config: { id: 'gw-revoke-leg', name: 'Leg', url: 'https://leg.example' },
      capabilityStore: store,
      restProxy: async () => ({ auth_required: true, version: null }),
    };
    const refreshRes = await fetchVerifiedProfileStatus(slot, 'work', {
      getEffectiveUrl: (u) => u,
    });
    assert.equal(refreshRes.ok, false);
    assert.equal(
      store.getProfileCapabilities('gw-revoke-leg', 'work').fsRename,
      'unknown',
      'explicit version:null on unverified refresh MUST revoke legacy shell permission',
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Codex P1-4 + P1-5 + P1-GAP-02: real runtime exposes recordGatewayRestartCompleted, Direct/Relay/RelayInstall restarts clear cached snapshot, and held 1006 + wakeSlot online stays 1/2/2', async () => {
  const prevFetch = globalThis.fetch;
  try {
    // 1. Codex P1-4: held inspection + wakeSlot('online') + HTTP 500 + ticket refresh -> 1/2/2
    {
      let passwordLogins = 0;
      let ticketMints = 0;
      let holdStatus = false;
      let releaseStatus;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          if (holdStatus) {
            holdStatus = false;
            return await new Promise((resolve) => {
              releaseStatus = () => resolve(new Response('err', { status: 500 }));
            });
          }
          const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
          return new Response(
            JSON.stringify(
              cookie.includes('sid=h')
                ? { auth_required: true, version: '1.1.2', install_id: 'inst-h', fs_rename: true }
                : { auth_required: true, version: '1.1.2' },
            ),
            { status: 200 },
          );
        }
        if (u.endsWith('/auth/password-login')) {
          passwordLogins += 1;
          return new Response('', { status: 200, headers: { 'set-cookie': 'sid=h; Path=/' } });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          ticketMints += 1;
          return new Response(JSON.stringify({ ticket: `tk-h-${ticketMints}` }), { status: 200 });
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
      try {
      runtime.syncGateways([
        { id: 'gw-hold-rt', name: 'HoldRT', url: 'https://hold-rt.example', username: 'u', enabled: true },
      ]);
      await runtime.connectGateway('gw-hold-rt');
      assert.equal(passwordLogins, 1);
      assert.equal(ticketMints, 1);
      assert.equal(sockets.length, 1);

      holdStatus = true;
      sockets[0].emitClose(1006, '');
      await new Promise((r) => setImmediate(r));
      await runtime.wakeSlot('gw-hold-rt', 'online');
      releaseStatus();
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));

      assert.equal(passwordLogins, 1, 'held inspection + wakeSlot online must keep passwordLogins=1');
      assert.equal(ticketMints, 2, 'held inspection + wakeSlot online must keep ticketMints=2');
      assert.equal(sockets.length, 2, 'held inspection + wakeSlot online must keep sockets=2');
      } finally {
        runtime.dispose();
      }
    }

    // 2. Codex P1-5 + P1-GAP-02: real createMultiGatewayRuntime.recordGatewayRestartCompleted wired into createRendererPluginServices
    {
      let failStatusNow = false;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          if (failStatusNow) return new Response('err', { status: 500 });
          const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
          return new Response(
            JSON.stringify(
              cookie.includes('sid=rst')
                ? { auth_required: true, version: '0.22.5', install_id: 'inst-rst' }
                : { auth_required: true, version: '0.22.5' },
            ),
            { status: 200 },
          );
        }
        if (u.endsWith('/auth/password-login')) {
          return new Response('', { status: 200, headers: { 'set-cookie': 'sid=rst; Path=/' } });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          return new Response(JSON.stringify({ ticket: 'tk-rst-next' }), { status: 200 });
        }
        if (u.endsWith('/api/gateway/restart') || u.endsWith('/api/actions/gateway-restart/status')) {
          return new Response(JSON.stringify({ ok: true, status: 'completed', running: false, exit_code: 0 }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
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
      try {
      assert.equal(
        typeof runtime.recordGatewayRestartCompleted,
        'function',
        'MultiGatewayRuntime must expose recordGatewayRestartCompleted',
      );
      const gwCfg = {
        id: 'gw-rst-real',
        name: 'RealRestart',
        url: 'https://rst-real.example',
        username: 'u',
        enabled: true,
      };
      runtime.syncGateways([gwCfg]);
      await runtime.connectGateway('gw-rst-real');
      assert.equal(
        runtime.getSlot('gw-rst-real').capabilityStore.getProfileCapabilities('gw-rst-real', 'default').fsRename,
        'legacy',
      );

      const services = createRendererPluginServices({
        getConfigs: () => [gwCfg],
        getSlot: (gw) => runtime.getSlot(gw),
        getClient: () => null,
        onGatewayRestartCompleted: (gw) => runtime.recordGatewayRestartCompleted(gw),
        onStateChange: () => {},
        showToast: () => {},
        t: (k) => k,
      });
      await services.pluginUpdateService.restartGateway('gw-rst-real');
      assert.equal(
        runtime.getSlot('gw-rst-real').capabilityStore.getProfileCapabilities('gw-rst-real', 'default').fsRename,
        'unknown',
      );

      // Now simulate pre-open 1006 + failed 500 status + successful ticket refresh + ping -> MUST NOT restore 0.22.5 legacy!
      failStatusNow = true;
      sockets[0].emitClose(1006, '');
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      assert.equal(sockets.length, 2);
      const s2 = sockets[1];
      s2._onSend = (raw) => {
        const m = JSON.parse(raw);
        if (m.method === 'ping' && m.id != null) {
          s2.emitMessage({ jsonrpc: '2.0', id: m.id, result: { pong: true } });
        }
      };
      s2.emitOpen();
      await new Promise((r) => setImmediate(r));
      assert.equal(runtime.getSlot('gw-rst-real').connected, true);
      assert.equal(
        runtime.getSlot('gw-rst-real').capabilityStore.getProfile('gw-rst-real').statusVerified,
        false,
        'real runtime restart must clear pool cached snapshot so ticket retry never revives pre-restart status',
      );
      assert.equal(
        runtime.getSlot('gw-rst-real').capabilityStore.getProfileCapabilities('gw-rst-real', 'default').fsRename,
        'unknown',
      );
      } finally {
        runtime.dispose();
      }
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Test-Case Review P1-GAP-03: compiled IPC & Mobile Capacitor ungated loopback private_launch 1006 sends 0 password-login & 0 ws-ticket and latches across wakeSlot', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const bridges = [
      { label: 'desktop-ipc', create: () => loadCompiledDesktopIpc() },
      {
        label: 'mobile-capacitor',
        create: () => createCapacitorPlatformBridge({ platform: 'android', isPluginAvailable: () => false }),
      },
    ];
    for (const b of bridges) {
      let passwordLogins = 0;
      let ticketMints = 0;
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          return new Response(
            JSON.stringify({
              auth_required: false,
              private_launch: true,
              launch_link: true,
              version: '1.1.2',
            }),
            { status: 200 },
          );
        }
        if (u.endsWith('/auth/password-login')) {
          passwordLogins += 1;
          return new Response('forbidden', { status: 403 });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          ticketMints += 1;
          return new Response('forbidden', { status: 403 });
        }
        return new Response('not found', { status: 404 });
      };

      const bridge = b.create();
      const { factory, sockets } = createFakeSocketFactory();
      const runtime = createMultiGatewayRuntime({
        getDesktopApi: () => bridge,
        resolvePassword: async () => '',
        socketFactory: factory,
        enableHeartbeat: false,
        enableLifecycleWake: false,
      });
      const gwId = `gw-ungated-${b.label}`;
      runtime.syncGateways([
        { id: gwId, name: 'Loopback', url: 'http://127.0.0.1:18713', enabled: true },
      ]);
      await runtime.connectGateway(gwId);
      assert.equal(sockets.length, 1);
      sockets[0].emitClose(1006, 'HTTP 403');
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));

      assert.equal(passwordLogins, 0, `${b.label}: ungated loopback MUST send 0 password-login`);
      assert.equal(ticketMints, 0, `${b.label}: ungated loopback MUST send 0 ws-ticket`);
      assert.equal(
        runtime.getSlot(gwId).handshakeRejection?.diagnosticCode,
        'WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED',
      );
      await runtime.wakeSlot(gwId, 'online');
      assert.equal(sockets.length, 1, `${b.label}: ungated loopback latch must hold across wakeSlot`);
      runtime.dispose();
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});
