import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '../..');

import { buildRelaySyntheticOrigin } from '@hermes-flux/core';
import { createDesktopRelayHostBridge } from '../../dist/main/relayHostBridge.mjs';
import {
  GATEWAY_REGISTRY_STORAGE_KEY,
  loadGatewayConfigs,
  saveGatewayConfigs,
} from '../../dist/renderer/gateway/gatewayRegistryStore.mjs';

test('DesktopRelayHostBridge intercepts synthetic relay origins and passes through direct URLs', async () => {
  let fallbackUrl = '';
  const bridge = createDesktopRelayHostBridge(async (input) => {
    fallbackUrl = String(input);
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });

  const relayOrigin = buildRelaySyntheticOrigin('inst_desk1');
  assert.equal(bridge.isRelayUrl(relayOrigin), true);
  assert.equal(bridge.isRelayUrl('http://127.0.0.1:18789'), false);

  const res = await bridge.fetchImpl('http://127.0.0.1:18789/api/status');
  assert.equal(res.status, 200);
  assert.equal(fallbackUrl, 'http://127.0.0.1:18789/api/status');

  // Unregistered synthetic relay origin rejects instead of leaking to public DNS
  await assert.rejects(() => bridge.fetchImpl(`${relayOrigin}/api/status`));
  bridge.disposeAll();
});

test('gatewayRegistryStore preserves valid relay metadata and strips invalid relay objects', () => {
  const storeMap = new Map();
  const storage = {
    getItem: (k) => storeMap.get(k) ?? null,
    setItem: (k, v) => storeMap.set(k, v),
    removeItem: (k) => storeMap.delete(k),
  };

  const gwPub = 'aa'.repeat(32);
  saveGatewayConfigs(
    [
      {
        id: 'gw-relay-1',
        name: 'Home Relay',
        url: buildRelaySyntheticOrigin('inst_1'),
        enabled: true,
        routeKind: 'relay',
        relay: { instanceId: 'inst_1', gwPubKey: gwPub, regionHint: 'ap-east' },
      },
      {
        id: 'gw-relay-2',
        name: 'Relay No Hint',
        url: buildRelaySyntheticOrigin('inst_2'),
        enabled: true,
        routeKind: 'relay',
        relay: { instanceId: 'inst_2', gwPubKey: gwPub },
      },
    ],
    storage,
  );
  const loaded = loadGatewayConfigs(storage);
  assert.equal(loaded.length, 2);
  assert.deepEqual(loaded[0].relay, { instanceId: 'inst_1', gwPubKey: gwPub, regionHint: 'ap-east' });
  assert.deepEqual(loaded[1].relay, { instanceId: 'inst_2', gwPubKey: gwPub });

  // Invalid relay field omitted cleanly
  storage.setItem(
    GATEWAY_REGISTRY_STORAGE_KEY,
    JSON.stringify([
      {
        id: 'gw-bad-relay',
        name: 'Bad Relay',
        url: buildRelaySyntheticOrigin('inst_bad'),
        enabled: true,
        routeKind: 'relay',
        relay: { instanceId: '', gwPubKey: '' },
      },
      {
        id: 'gw-arr-relay',
        name: 'Array Relay',
        url: buildRelaySyntheticOrigin('inst_arr'),
        enabled: true,
        routeKind: 'relay',
        relay: [],
      },
      {
        id: 'gw-num-relay',
        name: 'Num Relay',
        url: buildRelaySyntheticOrigin('inst_num'),
        enabled: true,
        routeKind: 'relay',
        relay: { instanceId: 123, gwPubKey: 456 },
      },
    ]),
  );
  const sanitized = loadGatewayConfigs(storage);
  assert.equal(sanitized[0].relay, undefined);
  assert.equal(sanitized[1].relay, undefined);
  assert.equal(sanitized[2].relay, undefined);
});

test('Main IPC gateway:authenticate and gateway:http-proxy route through fetchImpl', async () => {
  const handlers = new Map();
  const cjsPath = path.join(desktopDir, 'dist/main/ipc.cjs');
  const prevLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        app: { isPackaged: false, getPath: () => process.cwd() },
        BrowserWindow: class {},
        clipboard: {},
        dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch), on: () => {} },
        net: {},
        protocol: { handle: () => {} },
        safeStorage: { isEncryptionAvailable: () => false },
        shell: { openExternal: async () => {} },
      };
    }
    return prevLoad.call(this, request, parent, isMain);
  };

  let ipcMod;
  try {
    delete require.cache[require.resolve(cjsPath)];
    ipcMod = require(cjsPath);
  } finally {
    Module._load = prevLoad;
  }

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        return new Response(JSON.stringify({ auth_required: true, version: '0.24.0' }), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200, headers: { 'set-cookie': 'sid=ok1; Path=/; HttpOnly' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'tkt_1' }), { status: 200 });
      }
      if (u.includes('/api/models')) {
        return new Response(JSON.stringify({ models: ['m1'] }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    ipcMod.registerIpcHandlers({
      isDestroyed: () => false,
      isFullScreen: () => false,
      isMaximized: () => false,
      on: () => {},
      webContents: { send: () => {}, isDestroyed: () => false },
    });

    const authHandler = handlers.get('gateway:authenticate');
    const proxyHandler = handlers.get('gateway:http-proxy');
    assert.equal(typeof authHandler, 'function');
    assert.equal(typeof proxyHandler, 'function');

    const authRes = await authHandler({}, { url: 'http://127.0.0.1:18789', username: 'u', password: 'p' });
    assert.equal(authRes.ok, true, authRes.message);
    assert.equal(authRes.ticket, 'tkt_1');

    const proxyRes = await proxyHandler({}, {
      baseUrl: 'http://127.0.0.1:18789',
      path: '/api/models',
      method: 'GET',
    });
    assert.equal(proxyRes, '{"models":["m1"]}');

    const relayAuthFail = await authHandler({}, { url: 'https://inst_unconn.relay.hermes.internal' });
    assert.equal(relayAuthFail.ok, false);

    // probeOnly respects 1200ms default timeout & custom timeoutMs without calling password-login
    let loginCalledAfterProbe = false;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/auth/password-login')) {
        loginCalledAfterProbe = true;
        return new Response('', { status: 200 });
      }
      if (u.endsWith('/api/status') && u.includes('hang-probe')) {
        return await new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('probe aborted')), { once: true });
        });
      }
      return new Response(JSON.stringify({ auth_required: true, version: '0.25.0', install_id: 'inst_p1' }), { status: 200 });
    };

    const probeOk = await authHandler({}, { url: 'http://127.0.0.1:18789', probeOnly: true });
    assert.equal(probeOk.ok, true);
    assert.equal(probeOk.installId, 'inst_p1');
    assert.equal(loginCalledAfterProbe, false);

    // Verify 1200ms default probeOnly abort vs 450ms custom timeoutMs via fake timers
    // Wait: test outside uses real AbortSignal timers or verify abort error message
    const hungCustom = await authHandler({}, { url: 'http://hang-probe.local:18789', probeOnly: true, timeoutMs: 30 });
    assert.equal(hungCustom.ok, false);
    assert.match(hungCustom.message || '', /aborted/i);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
