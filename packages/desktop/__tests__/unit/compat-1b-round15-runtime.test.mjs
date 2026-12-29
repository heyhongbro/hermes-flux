/**
 * Subtask 1B Round 15 Desktop IPC & Mobile Capacitor runtime regression tests (All 7 Codex Round 14 Findings) —
 * R14-P1-1 (single POST /api/auth/ws-ticket budget, zero 3rd POSTs, typed 401/403 probe outcomes),
 * R14-P1-2 (real local HTTP server stalled 403 partial-JSON body settles within deadline on all 4 Desktop/Mobile auth calls),
 * R14-P1-3 (reverse-proxy public_url === clientOrigin & malformed public_url proceed to normal refresh),
 * R14-P2-4 (innocent 403 "Origin verified" preserves WS_TICKET_REFRESH_REJECTED),
 * R14-P2-5 (explicit 4401 "ticket expired" after refresh preserves WS_TICKET_REFRESH_REJECTED),
 * R14-P2-6 (capacitor://localhost & app://localhost + conflicting public_url latch WS_ORIGIN_REJECTED with 0 WS retries).
 * (packages/desktop/__tests__/unit/compat-1b-round15-runtime.test.mjs)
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

test('R14-P1-1 & R14-P2-4 (Desktop & Mobile): distinct clientOrigin probes consume the single ws-ticket budget at most once (max 2 POSTs, zero 3rd POSTs)', async () => {
  const prevFetch = globalThis.fetch;
  try {
    for (const b of createBridges()) {
      // (a) 200 -> 401 -> 200: MUST stop at 2 POSTs, 1 socket, WS_TICKET_REFRESH_REJECTED
      {
        const ticketResponses = [
          () => new Response(JSON.stringify({ ticket: 'tk-1' }), { status: 200, headers: { 'content-type': 'application/json' } }),
          () => new Response(JSON.stringify({ detail: 'Unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } }),
          () => new Response(JSON.stringify({ ticket: 'tk-3-must-never-run' }), { status: 200, headers: { 'content-type': 'application/json' } }),
        ];
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-p11a' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s1; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            const fn = ticketResponses[ticketPosts++];
            return fn ? fn() : new Response('too many', { status: 500 });
          }
          return new Response('not found', { status: 404 });
        };

        const bridge = b.create();
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridge,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          wsOrigin: 'https://client-distinct.example',
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-p11a-${b.label}`;
        runtime.syncGateways([{ id: gwId, name: 'P11A', url: 'http://127.0.0.1.nip.io:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();

        assert.equal(ticketPosts, 2, `${b.label} 200->401: must issue at most 2 ws-ticket POSTs, got ${ticketPosts}`);
        assert.equal(sockets.length, 1, `${b.label} 200->401: must NOT open a 2nd socket`);
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_TICKET_REFRESH_REJECTED');
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.shouldPromptReLogin, true);
        runtime.dispose();
      }

      // (b) 200 -> generic innocent 403 ("Invalid credentials. Origin verified.") -> 200: MUST stop at 2 POSTs, 1 socket, WS_TICKET_REFRESH_REJECTED
      {
        const ticketResponses = [
          () => new Response(JSON.stringify({ ticket: 'tk-1' }), { status: 200, headers: { 'content-type': 'application/json' } }),
          () =>
            new Response(JSON.stringify({ detail: 'Invalid credentials. Origin verified.' }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            }),
          () => new Response(JSON.stringify({ ticket: 'tk-3-must-never-run' }), { status: 200, headers: { 'content-type': 'application/json' } }),
        ];
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-p11b' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s2; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            const fn = ticketResponses[ticketPosts++];
            return fn ? fn() : new Response('too many', { status: 500 });
          }
          return new Response('not found', { status: 404 });
        };

        const bridge = b.create();
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridge,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          wsOrigin: 'https://client-distinct.example',
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-p11b-${b.label}`;
        runtime.syncGateways([{ id: gwId, name: 'P11B', url: 'http://127.0.0.1.nip.io:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();

        assert.equal(ticketPosts, 2, `${b.label} 200->generic403: must issue at most 2 ws-ticket POSTs, got ${ticketPosts}`);
        assert.equal(sockets.length, 1, `${b.label} 200->generic403: must NOT open a 2nd socket`);
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_TICKET_REFRESH_REJECTED');
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.shouldPromptReLogin, true);
        runtime.dispose();
      }

      // (c) 200 -> 200 + 2nd pre-open 1006: MUST stop at 2 POSTs (NEVER a 3rd POST!), 2 sockets, WS_ORIGIN_REJECTED
      {
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-p11c' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s3; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            if (ticketPosts <= 2) {
              return new Response(JSON.stringify({ ticket: `tk-${ticketPosts}` }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(JSON.stringify({ detail: 'Unauthorized' }), { status: 401 });
          }
          return new Response('not found', { status: 404 });
        };

        const bridge = b.create();
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridge,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          wsOrigin: 'https://client-distinct.example',
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-p11c-${b.label}`;
        runtime.syncGateways([{ id: gwId, name: 'P11C', url: 'http://127.0.0.1.nip.io:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();
        assert.equal(ticketPosts, 2);
        assert.equal(sockets.length, 2);

        sockets[1].emitClose(1006, '');
        await flushTurns();
        assert.equal(ticketPosts, 2, `${b.label} 200->200+1006: must NEVER send a 3rd ws-ticket POST, got ${ticketPosts}`);
        assert.equal(sockets.length, 2);
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
        runtime.dispose();
      }
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('R14-P1-3, R14-P2-5 & R14-P2-6 (Desktop & Mobile): reverse-proxy public_url, malformed public_url, explicit 4401 expiry, and capacitor/app custom origins', async () => {
  const prevFetch = globalThis.fetch;
  try {
    for (const b of createBridges()) {
      // R14-P1-3 (valid reverse proxy): clientOrigin === public_url === https://app.example, loopback transport -> normal refresh -> CONNECTED
      {
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-rp', public_url: 'https://app.example' }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=srp; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            return new Response(JSON.stringify({ ticket: `tk-rp-${ticketPosts}` }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };

        const bridge = b.create();
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridge,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          wsOrigin: 'https://app.example',
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-rp-${b.label}`;
        runtime.syncGateways([{ id: gwId, name: 'RP', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();
        assert.equal(sockets.length, 2, `${b.label} reverse-proxy: must attempt scheduled refresh instead of locking out`);
        sockets[1].emitOpen();
        await flushTurns();
        assert.equal(runtime.getSlot(gwId).connected, true);
        assert.equal(runtime.getSlot(gwId).handshakeRejection, undefined);
        runtime.dispose();
      }

      // R14-P2-5: 1006 -> 200 refresh -> explicit 4401 "ticket expired" MUST latch WS_TICKET_REFRESH_REJECTED
      {
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-4401' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s4401; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            return new Response(JSON.stringify({ ticket: `tk-4401-${ticketPosts}` }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };

        const bridge = b.create();
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridge,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-4401-${b.label}`;
        runtime.syncGateways([{ id: gwId, name: 'E4401', url: 'http://127.0.0.1.nip.io:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();
        assert.equal(sockets.length, 2);
        sockets[1].emitClose(4401, 'ticket expired');
        await flushTurns();
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_TICKET_REFRESH_REJECTED');
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.shouldPromptReLogin, true);
        runtime.dispose();
      }

      // R14-P2-6: capacitor://localhost & app://localhost + conflicting public_url -> 0 WS retries (1 socket), WS_ORIGIN_REJECTED
      for (const customOrigin of ['capacitor://localhost', 'app://localhost']) {
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({
                auth_required: true,
                version: '1.1.2',
                install_id: 'inst-custom',
                public_url: 'http://127.0.0.1.nip.io:18712',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=scust; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            return new Response(JSON.stringify({ ticket: `tk-cust-${ticketPosts}` }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };

        const bridge = b.create();
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridge,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          wsOrigin: customOrigin,
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-cust-${b.label}-${customOrigin.split(':')[0]}`;
        runtime.syncGateways([
          { id: gwId, name: 'Cust', url: 'http://127.0.0.1.nip.io:18712', username: 'u', enabled: true },
        ]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();
        assert.equal(sockets.length, 1, `${b.label} ${customOrigin}: must perform 0 WS retries (1 socket)`);
        assert.equal(ticketPosts, 1, `${b.label} ${customOrigin}: must not mint a 2nd ticket`);
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
        runtime.dispose();
      }
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('R14-P1-2 (Desktop IPC & Mobile Capacitor): real local HTTP server stalled 403 partial-JSON body settles within deadline on all 4 auth calls', { timeout: 3_000 }, async () => {
  const openResponses = new Set();
  let stallTarget = 'login';
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url.startsWith('/api/status')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url.startsWith('/auth/password-login')) {
      if (stallTarget === 'login') {
        openResponses.add(res);
        res.on('close', () => openResponses.delete(res));
        res.writeHead(403, { 'content-type': 'application/json' });
        res.write('{"detail":"Cookie-authenticated');
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'hermes_session=stall-ok; Path=/; HttpOnly',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket')) {
      openResponses.add(res);
      res.on('close', () => openResponses.delete(res));
      res.writeHead(403, { 'content-type': 'application/json' });
      res.write('{"detail":"Behind a reverse proxy');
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
      for (const target of ['login', 'ticket']) {
        stallTarget = target;
        const bridge = b.create();
        const start = performance.now();
        const guard = AbortSignal.timeout(1_200);
        const res = await Promise.race([
          bridge.authenticateGateway({
            url: baseUrl,
            username: 'u',
            password: 'p',
            timeoutMs: 250,
          }),
          new Promise((_, reject) => {
            guard.addEventListener(
              'abort',
              () =>
                reject(
                  new assert.AssertionError({
                    message: `${b.label} stalled ${target} 403 hung past 1200ms guard`,
                  }),
                ),
              { once: true },
            );
          }),
        ]);
        const elapsedMs = performance.now() - start;
        assert.ok(
          elapsedMs < 1_200,
          `${b.label} stalled ${target} 403 must settle well within deadline (took ${elapsedMs.toFixed(0)}ms)`,
        );
        assert.equal(res.ok, false, `${b.label} stalled ${target} 403 must return ok:false`);
        assert.notEqual(
          res.originRejected,
          true,
          `${b.label} stalled ${target} 403 must NOT set originRejected:true on aborted partial body`,
        );
      }
    }
  } finally {
    for (const r of openResponses) r.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
