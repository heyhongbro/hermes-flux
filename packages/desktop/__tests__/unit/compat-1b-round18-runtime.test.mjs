/**
 * Subtask 1B Round 18 Desktop IPC & Mobile Capacitor runtime regression tests (`R17-P2-3`) —
 * Verifies HTTP 200 login responses declared as JSON with a truncated/malformed non-empty body
 * (`res.end('{"ok":')`) fail closed on BOTH Desktop IPC and Mobile Capacitor with:
 *   - ok: false
 *   - ZERO committed session cookies (subsequent Desktop httpProxy sends no Cookie header)
 *   - ZERO POST /api/auth/ws-ticket calls
 *   - ZERO WS sockets opened
 * while preserving legitimate completed empty 200/204 and text/plain completed 200 login responses.
 * (packages/desktop/__tests__/unit/compat-1b-round18-runtime.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '../..');

import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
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
    };
    sockets.push(s);
    return s;
  };
  return { factory, sockets };
}

function createBridges() {
  return [
    { label: 'desktop', create: () => loadCompiledDesktopIpc() },
    { label: 'mobile', create: () => createCapacitorPlatformBridge({ httpProxyTimeoutMs: 5_000 }) },
  ];
}

async function flushTurns(count = 4) {
  for (let i = 0; i < count; i += 1) {
    await new Promise((r) => setImmediate(r));
  }
}

test('R17-P2-3 (Desktop IPC & Mobile Capacitor): truncated JSON 200 login commits 0 cookies, makes 0 ticket POSTs, and opens 0 sockets while empty 200/204 and text/plain 200 succeed', { timeout: 6_000 }, async () => {
  let loginMode = 'truncated-json-200';
  let ticketPostCount = 0;
  let lastProxyCookieHeader = undefined;

  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url.startsWith('/api/status')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url.startsWith('/api/probe-cookie')) {
      lastProxyCookieHeader = req.headers.cookie;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.startsWith('/auth/password-login')) {
      if (loginMode === 'truncated-json-200') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'set-cookie': 'hermes_session=r18-truncated-must-not-commit; Path=/; HttpOnly',
        });
        res.end('{"ok":');
        return;
      }
      if (loginMode === 'empty-json-200') {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'hermes_session=r18-empty-200; Path=/; HttpOnly',
        });
        res.end();
        return;
      }
      if (loginMode === 'empty-204') {
        res.writeHead(204, {
          'set-cookie': 'hermes_session=r18-empty-204; Path=/; HttpOnly',
        });
        res.end();
        return;
      }
      if (loginMode === 'text-plain-200') {
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'set-cookie': 'hermes_session=r18-text-200; Path=/; HttpOnly',
        });
        res.end('OK');
        return;
      }
    }
    if (url.startsWith('/api/auth/ws-ticket')) {
      ticketPostCount += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk-r18-${ticketPostCount}` }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    for (const b of createBridges()) {
      // 1. Truncated JSON 200 login -> ok:false, 0 ticket calls, 0 WS sockets, 0 committed cookies
      loginMode = 'truncated-json-200';
      ticketPostCount = 0;
      lastProxyCookieHeader = undefined;

      const bridge = b.create();
      const authRes = await bridge.authenticateGateway({
        url: baseUrl,
        username: 'u',
        password: 'p',
        timeoutMs: 1_500,
      });
      assert.equal(authRes.ok, false, `${b.label} truncated-json-200 MUST return ok:false, got ${JSON.stringify(authRes)}`);
      assert.equal(ticketPostCount, 0, `${b.label} truncated-json-200 MUST NOT call /api/auth/ws-ticket (called ${ticketPostCount}x)`);

      // Verify Desktop cookiePool committed ZERO cookies on the failed truncated JSON login
      if (b.label === 'desktop') {
        await bridge.httpProxy({ baseUrl, path: '/api/probe-cookie', method: 'GET', noRetry: true });
        assert.equal(
          lastProxyCookieHeader,
          undefined,
          `desktop httpProxy must NOT forward uncommitted cookie after truncated JSON 200 login (got ${String(lastProxyCookieHeader)})`,
        );
      }

      // Verify MultiGatewayRuntime opens ZERO WS sockets
      const { factory, sockets } = createFakeSocketFactory();
      const runtime = createMultiGatewayRuntime({
        getDesktopApi: () => bridge,
        resolvePassword: async () => 'p',
        socketFactory: factory,
        enableHeartbeat: false,
        enableLifecycleWake: false,
      });
      const gwId = `gw-r18-trunc-${b.label}`;
      runtime.syncGateways([{ id: gwId, name: 'Trunc', url: baseUrl, username: 'u', enabled: true }]);
      await runtime.connectGateway(gwId);
      await flushTurns();
      assert.equal(ticketPostCount, 0, `${b.label} runtime truncated-json-200 MUST make 0 ticket calls`);
      assert.equal(sockets.length, 0, `${b.label} runtime truncated-json-200 MUST open 0 WS sockets`);
      runtime.dispose();

      // 2. Legitimate empty 200 (even with application/json header), 204, and text/plain 200 MUST succeed
      for (const okMode of ['empty-json-200', 'empty-204', 'text-plain-200']) {
        loginMode = okMode;
        ticketPostCount = 0;
        const okBridge = b.create();
        const okRes = await okBridge.authenticateGateway({
          url: baseUrl,
          username: 'u',
          password: 'p',
          timeoutMs: 1_500,
        });
        assert.equal(okRes.ok, true, `${b.label} ${okMode} login must succeed, got ${JSON.stringify(okRes)}`);
        assert.ok(typeof okRes.ticket === 'string' && okRes.ticket.length > 0);
        assert.equal(ticketPostCount, 1);
      }
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
