/**
 * Subtask 1B Round 17 Desktop IPC & Mobile Capacitor runtime regression tests (`R16-P2-3`, `R16-P2-4`) —
 * R16-P2-3 (stalled HTTP 200 login body fails within deadline with 0 ticket POSTs and 0 WS sockets;
 *           legitimate empty completed 200/204 login responses succeed normally on Desktop IPC & Mobile Capacitor),
 * R16-P2-4 ("CSRF token validation failed" & 'Origin "null" not allowed' latch WS_ORIGIN_REJECTED across
 *           login, initial ticket, refresh, and status fallback on both bridges; neutral controls preserved).
 * (packages/desktop/__tests__/unit/compat-1b-round17-runtime.test.mjs)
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
      send(raw) {
        try {
          const msg = JSON.parse(raw);
          if (msg && msg.id != null) {
            queueMicrotask(() => {
              if (!this.closed) {
                this.onmessage?.({
                  data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }),
                });
              }
            });
          }
        // gate-degrade: fake socket ignores non-JSON frames
        } catch {
          return;
        }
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

test('R16-P2-3 (Desktop IPC & Mobile Capacitor): stalled HTTP 200 login body fails with 0 ticket POSTs and 0 WS sockets while completed empty 200/204 login succeeds', { timeout: 6_000 }, async () => {
  const openResponses = new Set();
  let loginMode = 'stalled-200';
  let ticketPostCount = 0;

  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url.startsWith('/api/status')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url.startsWith('/auth/password-login')) {
      if (loginMode === 'stalled-200') {
        openResponses.add(res);
        res.on('close', () => openResponses.delete(res));
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': 'hermes_session=r17-stall; Path=/; HttpOnly',
        });
        res.write('{"ok":');
        return;
      }
      if (loginMode === 'empty-200') {
        res.writeHead(200, {
          'set-cookie': 'hermes_session=r17-empty200; Path=/; HttpOnly',
        });
        res.end();
        return;
      }
      if (loginMode === 'empty-204') {
        res.writeHead(204, {
          'set-cookie': 'hermes_session=r17-empty204; Path=/; HttpOnly',
        });
        res.end();
        return;
      }
    }
    if (url.startsWith('/api/auth/ws-ticket')) {
      ticketPostCount += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ticket: `tk-r17-${ticketPostCount}` }));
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
      // 1. Stalled HTTP 200 login -> ok:false within deadline, ZERO ticket calls, ZERO WS sockets
      loginMode = 'stalled-200';
      ticketPostCount = 0;
      const bridgeStall = b.create();
      const start = performance.now();
      const guard = AbortSignal.timeout(1_200);
      const stallRes = await Promise.race([
        bridgeStall.authenticateGateway({
          url: baseUrl,
          username: 'u',
          password: 'p',
          timeoutMs: 250,
        }),
        new Promise((_, reject) => {
          guard.addEventListener(
            'abort',
            () => reject(new assert.AssertionError({ message: `${b.label} stalled-200 login hung past 1200ms guard` })),
            { once: true },
          );
        }),
      ]);
      const elapsedMs = performance.now() - start;
      assert.ok(elapsedMs < 1_200, `${b.label} stalled-200 login took ${elapsedMs.toFixed(0)}ms`);
      assert.equal(stallRes.ok, false, `${b.label} stalled-200 login MUST return ok:false, got ${JSON.stringify(stallRes)}`);
      assert.equal(ticketPostCount, 0, `${b.label} stalled-200 login MUST NOT call /api/auth/ws-ticket (called ${ticketPostCount}x)`);

      const { factory, sockets } = createFakeSocketFactory();
      const runtime = createMultiGatewayRuntime({
        getDesktopApi: () => ({
          ...bridgeStall,
          authenticateGateway: (opts) => bridgeStall.authenticateGateway({ ...opts, timeoutMs: 250 }),
        }),
        resolvePassword: async () => 'p',
        socketFactory: factory,
        enableHeartbeat: false,
        enableLifecycleWake: false,
      });
      const gwId = `gw-r17-stall-${b.label}`;
      runtime.syncGateways([{ id: gwId, name: 'Stall', url: baseUrl, username: 'u', enabled: true }]);
      await runtime.connectGateway(gwId);
      await flushTurns();
      assert.equal(ticketPostCount, 0, `${b.label} runtime stalled-200 login MUST make 0 ticket calls`);
      assert.equal(sockets.length, 0, `${b.label} runtime stalled-200 login MUST open 0 WS sockets`);
      runtime.dispose();

      // 2. Legitimate empty completed 200 and 204 login responses MUST succeed and mint ticket
      for (const okMode of ['empty-200', 'empty-204']) {
        loginMode = okMode;
        ticketPostCount = 0;
        const bridgeOk = b.create();
        const okRes = await bridgeOk.authenticateGateway({
          url: baseUrl,
          username: 'u',
          password: 'p',
          timeoutMs: 1_500,
        });
        assert.equal(okRes.ok, true, `${b.label} ${okMode} login must succeed, got ${JSON.stringify(okRes)}`);
        assert.ok(typeof okRes.ticket === 'string' && okRes.ticket.length > 0, `${b.label} ${okMode} must mint ticket`);
        assert.equal(ticketPostCount, 1);
      }
    }
  } finally {
    for (const r of openResponses) r.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R16-P2-4 (Desktop IPC & Mobile Capacitor): compound CSRF and quoted Origin 403s latch WS_ORIGIN_REJECTED across login, initial ticket, refresh, and status fallback', async () => {
  const prevFetch = globalThis.fetch;
  try {
    for (const b of createBridges()) {
      for (const detail of ['CSRF token validation failed', 'Origin "null" not allowed']) {
        // Stage 1: Login HTTP 403
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ detail }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };
        {
          const bridge = b.create();
          const { factory, sockets } = createFakeSocketFactory();
          const runtime = createMultiGatewayRuntime({
            getDesktopApi: () => bridge,
            resolvePassword: async () => 'p',
            socketFactory: factory,
            enableHeartbeat: false,
            enableLifecycleWake: false,
          });
          const gwId = `gw-r17-login-${b.label}-${detail.length}`;
          runtime.syncGateways([{ id: gwId, name: 'L', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
          await runtime.connectGateway(gwId);
          await flushTurns();
          assert.equal(sockets.length, 0, `${b.label} login "${detail}": 0 sockets`);
          assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
          runtime.dispose();
        }

        // Stage 2: Initial ticket HTTP 403
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-init; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            return new Response(JSON.stringify({ detail }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };
        {
          const bridge = b.create();
          const { factory, sockets } = createFakeSocketFactory();
          const runtime = createMultiGatewayRuntime({
            getDesktopApi: () => bridge,
            resolvePassword: async () => 'p',
            socketFactory: factory,
            enableHeartbeat: false,
            enableLifecycleWake: false,
          });
          const gwId = `gw-r17-ticket-${b.label}-${detail.length}`;
          runtime.syncGateways([{ id: gwId, name: 'T', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
          await runtime.connectGateway(gwId);
          await flushTurns();
          assert.equal(sockets.length, 0, `${b.label} initial ticket "${detail}": 0 sockets`);
          assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
          runtime.dispose();
        }

        // Stage 3: Refresh HTTP 403
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-ref; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            if (ticketPosts === 1) {
              return new Response(JSON.stringify({ ticket: 'tk-ref-1' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(JSON.stringify({ detail }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };
        {
          const bridge = b.create();
          const { factory, sockets } = createFakeSocketFactory();
          const runtime = createMultiGatewayRuntime({
            getDesktopApi: () => bridge,
            resolvePassword: async () => 'p',
            socketFactory: factory,
            enableHeartbeat: false,
            enableLifecycleWake: false,
          });
          const gwId = `gw-r17-refresh-${b.label}-${detail.length}`;
          runtime.syncGateways([{ id: gwId, name: 'R', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
          await runtime.connectGateway(gwId);
          sockets[0].emitClose(1006, '');
          await flushTurns();
          assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
          runtime.dispose();
        }

        // Stage 4: Status fallback HTTP 403 on post-close probe
        let statusCalls = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            statusCalls += 1;
            if (statusCalls <= 2) {
              return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(JSON.stringify({ detail }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-st; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ticket: 'tk-st-1' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };
        {
          const bridge = b.create();
          const { factory, sockets } = createFakeSocketFactory();
          const runtime = createMultiGatewayRuntime({
            getDesktopApi: () => bridge,
            resolvePassword: async () => 'p',
            socketFactory: factory,
            enableHeartbeat: false,
            enableLifecycleWake: false,
          });
          const gwId = `gw-r17-status-${b.label}-${detail.length}`;
          runtime.syncGateways([{ id: gwId, name: 'S', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
          await runtime.connectGateway(gwId);
          sockets[0].emitClose(1006, '');
          await flushTurns();
          assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
          runtime.dispose();
        }
      }
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});
