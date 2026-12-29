/**
 * Subtask 1B Round 3 regression tests — Cross-gateway rename fencing & WS handshake runtime races
 * (R2-1, R2-4)
 * (packages/desktop/__tests__/unit/compat-1b-round3-runtime.test.mjs)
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

test('R2-1: switching Gateway A -> B while A status fetch is in-flight NEVER executes shell.exec or POST /api/fs/rename on Gateway B', async () => {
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
    for (const scenario of [
      { name: 'legacy-0.22.5', statusPayload: { auth_required: false, version: '0.22.5' } },
      { name: 'supported-1.1.2', statusPayload: { auth_required: false, version: '1.1.2', fs_rename: true } },
    ]) {
      const store = createGatewayCapabilityStore();
      let resolveStatusA;
      const shellCallsByGw = { 'gw-a': 0, 'gw-b': 0 };
      const renameCallsByUrl = [];

      const clientA = {
        request: async (method) => {
          if (method === 'shell.exec') shellCallsByGw['gw-a'] += 1;
          return { code: 0, stdout: '', stderr: '' };
        },
      };
      const clientB = {
        request: async (method) => {
          if (method === 'shell.exec') shellCallsByGw['gw-b'] += 1;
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
                resolveStatusA = () => resolve(scenario.statusPayload);
              });
            }
            if (req.path === '/api/fs/rename') {
              renameCallsByUrl.push('https://a.example/api/fs/rename');
              return { ok: true, path: '/srv/renamed' };
            }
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
            if (req.path === '/api/fs/rename') {
              renameCallsByUrl.push('https://b.example/api/fs/rename');
              return { ok: true, path: '/srv/renamed' };
            }
            return { auth_required: false, version: '1.1.2', fs_rename: true };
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
            renameCallsByUrl.push(`${opts.baseUrl}${opts.path}`);
            return { ok: true, path: '/srv/renamed' };
          }
          return {};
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

      const pendingRename = actions.onRenameProjectDirectory('/srv/old', 'renamed');
      await new Promise((r) => setImmediate(r));

      // User switches active settings gateway to B while A's /api/status is still in-flight
      state.settingsSelectedGatewayId = 'gw-b';
      actions.onSelectSettingsGateway('gw-b');

      // Now Gateway A's /api/status resolves
      resolveStatusA();
      const res = await pendingRename;

      assert.equal(res.ok, false, `${scenario.name}: switched-away rename must abort cleanly`);
      assert.equal(shellCallsByGw['gw-b'], 0, `${scenario.name}: ZERO shell.exec calls allowed on Gateway B`);
      assert.equal(shellCallsByGw['gw-a'], 0, `${scenario.name}: ZERO shell.exec calls after switching away`);
      assert.equal(
        renameCallsByUrl.filter((u) => u.includes('b.example')).length,
        0,
        `${scenario.name}: ZERO POST /api/fs/rename calls allowed on Gateway B`,
      );
      assert.equal(
        renameCallsByUrl.length,
        0,
        `${scenario.name}: ZERO POST /api/fs/rename calls allowed after switching away`,
      );
    }
  } finally {
    globalThis.localStorage = prevLs;
  }
});

test('R2-4: failed-inspect caps retries without 2nd password login; unchanged syncGateways preserves origin latch; successful ticket refresh preserves verified capabilities', async (t) => {
  const prevFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });

  try {
    // 1. failed-inspect: /api/status fails during pre-handshake 1006 -> must NOT repeat password login
    {
      let passwordLogins = 0;
      let ticketMints = 0;
      let failStatusAfterLogin = false;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          if (failStatusAfterLogin) {
            return new Response('internal error', { status: 500 });
          }
          const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
          return new Response(
            JSON.stringify(
              cookie.includes('sid=fi')
                ? { auth_required: true, version: '1.1.2', install_id: 'inst-fi', fs_rename: true }
                : { auth_required: true, version: '1.1.2' },
            ),
            { status: 200 },
          );
        }
        if (u.endsWith('/auth/password-login')) {
          passwordLogins += 1;
          return new Response('', { status: 200, headers: { 'set-cookie': 'sid=fi; Path=/' } });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          ticketMints += 1;
          if (failStatusAfterLogin) {
            return new Response('ticket error', { status: 500 });
          }
          return new Response(JSON.stringify({ ticket: `tk-fi-${ticketMints}` }), { status: 200 });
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
        { id: 'gw-fi', name: 'FI', url: 'https://fi-r24.example', username: 'alice', enabled: true },
      ]);
      await runtime.connectGateway('gw-fi');
      assert.equal(passwordLogins, 1);
      assert.equal(ticketMints, 1);

      failStatusAfterLogin = true;
      sockets[0].emitClose(1006, '');
      await new Promise((r) => setImmediate(r));
      t.mock.timers.tick(30_000);
      await new Promise((r) => setImmediate(r));

      assert.equal(passwordLogins, 1, 'failed-inspect must NEVER run a 2nd password login');
      assert.ok(sockets.length <= 2, 'failed-inspect must cap socket retries to <= 1');
      assert.equal(runtime.getSlot('gw-fi').phase, 'offline');
      runtime.dispose();
    }

    // 2. origin + unchanged syncGateways must NOT clear latched WS_ORIGIN_REJECTED
    {
      let passwordLogins = 0;
      let ticketMints = 0;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
          return new Response(
            JSON.stringify(
              cookie.includes('sid=org')
                ? { auth_required: true, version: '1.1.2', install_id: 'inst-org', fs_rename: true }
                : { auth_required: true, version: '1.1.2' },
            ),
            { status: 200 },
          );
        }
        if (u.endsWith('/auth/password-login')) {
          passwordLogins += 1;
          return new Response('', { status: 200, headers: { 'set-cookie': 'sid=org; Path=/' } });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          ticketMints += 1;
          return new Response(JSON.stringify({ ticket: `tk-org-${ticketMints}` }), { status: 200 });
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
      const gwCfg = {
        id: 'gw-origin',
        name: 'OriginGW',
        url: 'https://origin-r24.example',
        username: 'alice',
        enabled: true,
      };
      runtime.syncGateways([gwCfg]);
      await runtime.connectGateway('gw-origin');
      assert.equal(passwordLogins, 1);
      assert.equal(ticketMints, 1);

      // 4403 Origin rejected latches terminal rejection
      sockets[0].emitClose(4403, 'Origin rejected');
      await new Promise((r) => setImmediate(r));
      assert.equal(runtime.getSlot('gw-origin').handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');

      // Calling syncGateways with IDENTICAL config MUST keep the latch intact!
      runtime.syncGateways([{ ...gwCfg }]);
      assert.equal(
        runtime.getSlot('gw-origin').handshakeRejection?.diagnosticCode,
        'WS_ORIGIN_REJECTED',
        'unchanged syncGateways must NOT clear WS_ORIGIN_REJECTED latch',
      );
      await runtime.wakeSlot('gw-origin', 'online');
      t.mock.timers.tick(30_000);
      await new Promise((r) => setImmediate(r));
      assert.equal(passwordLogins, 1, 'wakeSlot after unchanged syncGateways must NOT reconnect');
      assert.equal(ticketMints, 1);
      assert.equal(sockets.length, 1);

      // Positive control: actually changing username DOES clear the latch
      runtime.syncGateways([{ ...gwCfg, username: 'bob' }]);
      assert.equal(runtime.getSlot('gw-origin').handshakeRejection, undefined);
      runtime.dispose();
    }

    // 3. retry (successful single ticket refresh) MUST preserve statusVerified, authRequired, and fsRename
    {
      let passwordLogins = 0;
      let ticketMints = 0;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          const cookie = init?.headers?.Cookie || init?.headers?.cookie || '';
          return new Response(
            JSON.stringify(
              cookie.includes('sid=ret')
                ? { auth_required: true, version: '1.1.2', install_id: 'inst-ret', fs_rename: true }
                : { auth_required: true, version: '1.1.2' },
            ),
            { status: 200 },
          );
        }
        if (u.endsWith('/auth/password-login')) {
          passwordLogins += 1;
          return new Response('', { status: 200, headers: { 'set-cookie': 'sid=ret; Path=/' } });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          ticketMints += 1;
          return new Response(JSON.stringify({ ticket: `tk-ret-${ticketMints}` }), { status: 200 });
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
        { id: 'gw-retry-ok', name: 'RetryOK', url: 'https://retry-r24.example', username: 'alice', enabled: true },
      ]);
      await runtime.connectGateway('gw-retry-ok');
      assert.equal(sockets.length, 1);

      // 1st socket rejected pre-handshake -> single ticket refresh -> opens socket 2
      sockets[0].emitClose(1006, '');
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
      assert.equal(sockets.length, 2);
      assert.equal(passwordLogins, 1);
      assert.equal(ticketMints, 2);

      // Socket 2 completes handshake + receives gateway.ready
      const s2 = sockets[1];
      s2._onSend = (raw) => {
        const frame = JSON.parse(raw);
        if (frame.method === 'ping' && frame.id != null) {
          s2.emitMessage({ jsonrpc: '2.0', id: frame.id, result: { pong: true } });
        }
      };
      s2.emitOpen();
      await new Promise((r) => setImmediate(r));
      s2.emitMessage({
        jsonrpc: '2.0',
        method: 'gateway.ready',
        params: {
          replay_epoch: 'ep-ret-1',
          session_authority: true,
          heartbeat: true,
          replay_paging: true,
        },
      });
      await new Promise((r) => setImmediate(r));

      const slot = runtime.getSlot('gw-retry-ok');
      assert.equal(slot.connected, true);
      const cap = slot.capabilityStore.getProfile('gw-retry-ok');
      const prof = slot.capabilityStore.getProfileCapabilities('gw-retry-ok', 'default');
      assert.equal(cap.statusVerified, true, 'verified status MUST survive successful single ticket refresh');
      assert.equal(cap.auth.required, true, 'authRequired MUST survive successful single ticket refresh');
      assert.equal(prof.fsRename, 'supported', 'fsRename capability MUST survive successful single ticket refresh');
      runtime.dispose();
    }
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = prevFetch;
  }
});
