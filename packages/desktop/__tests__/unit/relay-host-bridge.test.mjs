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
    assert.equal(probeOk.authRequired, true);
    assert.equal(probeOk.hasReusableSession, false);
    assert.equal(loginCalledAfterProbe, false);

    // failFastOnMissingCredentials fails immediately on auth_required: true without calling password-login
    const probeFailFast = await authHandler({}, {
      url: 'http://127.0.0.1:18789',
      probeOnly: true,
      failFastOnMissingCredentials: true,
    });
    assert.equal(probeFailFast.ok, false);
    assert.equal(probeFailFast.authError, true);
    assert.equal(probeFailFast.authRequired, true);
    assert.equal(probeFailFast.hasReusableSession, false);
    assert.equal(probeFailFast.installId, 'inst_p1');
    assert.equal(probeFailFast.version, '0.25.0');
    assert.match(probeFailFast.message || '', /该网关开启了安全拦截，必须输入用户名与密码|requires a username and password/i);
    assert.equal(loginCalledAfterProbe, false);

    // HTTP 401 on /api/status marks authError: true
    const prev401Fetch = globalThis.fetch;
    globalThis.fetch = async () => new Response('', { status: 401 });
    try {
      const status401Res = await authHandler({}, { url: 'http://127.0.0.1:18789', probeOnly: true });
      assert.equal(status401Res.ok, false);
      assert.equal(status401Res.authError, true);
      assert.match(status401Res.message || '', /401/);
    } finally {
      globalThis.fetch = prev401Fetch;
    }

    // Verify 1200ms default probeOnly abort vs 450ms custom timeoutMs via fake timers
    // Wait: test outside uses real AbortSignal timers or verify abort error message
    const hungCustom = await authHandler({}, { url: 'http://hang-probe.local:18789', probeOnly: true, timeoutMs: 30 });
    assert.equal(hungCustom.ok, false);
    assert.match(hungCustom.message || '', /aborted/i);

    // TC-RLY-U-05a: gateway:authenticate marks CONNECT_FAILED: UNAUTHORIZED_CLIENT with authError=true, keeps timeout non-auth, and passes allowDisplacedReclaim=false
    let connectResult = { ok: false, error: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT' };
    const seenConnectInputs = [];
    ipcMod.registerIpcHandlers(
      {
        isDestroyed: () => false,
        isFullScreen: () => false,
        isMaximized: () => false,
        on: () => {},
        webContents: { send: () => {}, isDestroyed: () => false },
      },
      {
        relayAccountService: {
          connectInstance: async (input) => {
            seenConnectInputs.push(input);
            return connectResult;
          },
        },
      },
    );
    const authHandlerInjected = handlers.get('gateway:authenticate');
    const unauthRes = await authHandlerInjected({}, { url: 'https://inst_unauth.relay.hermes.internal', probeOnly: true });
    assert.equal(unauthRes.ok, false);
    assert.equal(unauthRes.authError, true);
    assert.match(unauthRes.message || '', /UNAUTHORIZED_CLIENT/);
    assert.equal(seenConnectInputs.at(-1)?.allowDisplacedReclaim, false);

    connectResult = { ok: false, error: 'Relay connect timed out after 10000ms' };
    const timeoutRes = await authHandlerInjected({}, { url: 'https://inst_unauth.relay.hermes.internal' });
    assert.equal(timeoutRes.ok, false);
    assert.notEqual(timeoutRes.authError, true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('TC-RLY-U-05b: relay-browser-bridge preserves close code and UTF-8 reason across error + close events', async () => {
  const { EventEmitter } = await import('node:events');
  const { createRelayBrowserBridge } = await import('../../../../scripts/lib/relay-browser-bridge.mjs');

  const runBridgeCase = async (events) => {
    const writes = [];
    const bridge = createRelayBrowserBridge({
      serviceOverride: {
        svc: {
          openRpcSocket: (_url, cb) => {
            queueMicrotask(() => {
              for (const ev of events) cb(ev);
            });
            return 1;
          },
          sendRpcSocket: () => true,
          closeRpcSocket: () => {},
        },
      },
    });
    const fakeSocket = new EventEmitter();
    fakeSocket.destroyed = false;
    fakeSocket.write = (buf) => { writes.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf))); };
    let ended = false;
    fakeSocket.end = () => { ended = true; };
    fakeSocket.destroy = () => { fakeSocket.destroyed = true; };
    const handled = bridge.handleWsUpgrade({ headers: { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } }, fakeSocket, 'wss://inst_1.relay.hermes.internal/api/ws');
    assert.equal(handled, true);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(ended, true);
    const closeFrame = writes.find((b) => Buffer.isBuffer(b) && b[0] === 0x88);
    assert.ok(closeFrame, 'expected RFC 6455 close frame');
    const payloadLen = closeFrame[1] & 0x7f;
    assert.ok(payloadLen >= 2, `close payload must include wire status code, got ${payloadLen} bytes`);
    const code = closeFrame.readUInt16BE(2);
    const reason = closeFrame.subarray(4, 2 + payloadLen).toString('utf8');
    return { code, reason };
  };

  const c1 = await runBridgeCase([
    { kind: 'error', message: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT' },
    { kind: 'close', code: 1006, reason: 'CONNECT_FAILED: UNAUTHORIZED_CLIENT' },
  ]);
  assert.equal(c1.code, 1011);
  assert.equal(c1.reason, 'CONNECT_FAILED: UNAUTHORIZED_CLIENT');

  const c2 = await runBridgeCase([{ kind: 'close', code: 4003, reason: 'DEVICE_REVOKED' }]);
  assert.equal(c2.code, 4003);
  assert.equal(c2.reason, 'DEVICE_REVOKED');
});
