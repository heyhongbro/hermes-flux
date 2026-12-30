/**
 * Subtask 1B Round 16 Desktop IPC & Mobile Capacitor runtime regression tests —
 * R15-P1-2 (real HTTP 200 stalled partial ticket body + blank/missing/malformed-JSON ticket -> ok:false & 0 sockets on Desktop & Mobile),
 * R15-P2-3 (malformed public_url https:bogus, https:///other.example, http://@other.example do NOT lock out Desktop or Mobile),
 * R15-P2-4 (invalid custom-scheme IPv6 app://[dead], app://[1:2:3], capacitor://[:::]:8080 never forwarded by Desktop IPC or Mobile Capacitor),
 * R15-P2-5 ("Origin verified but credentials invalid" never latches Origin; "Origin validation failed" latches WS_ORIGIN_REJECTED),
 * R15-P2-6 (ws_ticket_expired, token_expired, HTTP 401 after refresh -> WS_TICKET_REFRESH_REJECTED on both bridges).
 * (packages/desktop/__tests__/unit/compat-1b-round16-runtime.test.mjs)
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

test('R15-P1-2 (Desktop IPC & Mobile Capacitor): HTTP 200 stalled partial ticket body and blank/missing/malformed ticket fail closed with 0 sockets', { timeout: 6_000 }, async () => {
  const openResponses = new Set();
  let mode = 'stalled-200';
  const server = http.createServer((req, res) => {
    const url = req.url || '';
    if (url.startsWith('/api/status')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ auth_required: true, version: '1.1.2' }));
      return;
    }
    if (url.startsWith('/auth/password-login')) {
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'hermes_session=r16-ok; Path=/; HttpOnly',
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.startsWith('/api/auth/ws-ticket')) {
      if (mode === 'stalled-200') {
        openResponses.add(res);
        res.on('close', () => openResponses.delete(res));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"ticket":"tk-partial');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (mode === 'empty-obj') res.end('{}');
      else if (mode === 'blank-ticket') res.end(JSON.stringify({ ticket: '   ' }));
      else if (mode === 'non-string-ticket') res.end(JSON.stringify({ ticket: 42 }));
      else if (mode === 'malformed-json') res.end('{not-valid-json');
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
      for (const testMode of ['stalled-200', 'empty-obj', 'blank-ticket', 'non-string-ticket', 'malformed-json']) {
        mode = testMode;
        const bridge = b.create();
        const start = performance.now();
        const guard = AbortSignal.timeout(1_200);
        const authRes = await Promise.race([
          bridge.authenticateGateway({
            url: baseUrl,
            username: 'u',
            password: 'p',
            timeoutMs: 250,
          }),
          new Promise((_, reject) => {
            guard.addEventListener(
              'abort',
              () => reject(new assert.AssertionError({ message: `${b.label} ${testMode}: hung past 1200ms guard` })),
              { once: true },
            );
          }),
        ]);
        const elapsedMs = performance.now() - start;
        assert.ok(elapsedMs < 1_200, `${b.label} ${testMode}: took ${elapsedMs.toFixed(0)}ms`);
        assert.equal(authRes.ok, false, `${b.label} ${testMode}: MUST return ok:false, got ${JSON.stringify(authRes)}`);
        assert.equal(authRes.ticket, undefined, `${b.label} ${testMode}: MUST NOT return a ticket`);

        // Verify MultiGatewayRuntime opens ZERO sockets (never dials bare /api/ws)
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => ({
            ...bridge,
            authenticateGateway: (opts) => bridge.authenticateGateway({ ...opts, timeoutMs: 250 }),
          }),
          resolvePassword: async () => 'p',
          socketFactory: factory,
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-r16-${b.label}-${testMode}`;
        runtime.syncGateways([{ id: gwId, name: 'G', url: baseUrl, username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        await flushTurns();
        assert.equal(sockets.length, 0, `${b.label} ${testMode}: MUST open 0 WS sockets (never dial bare /api/ws)`);
        runtime.dispose();
      }
    }
  } finally {
    for (const r of openResponses) r.destroy();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('R15-P2-3, R15-P2-4, R15-P2-5 & R15-P2-6 (Desktop IPC & Mobile Capacitor): end-to-end malformed public_url, invalid custom IPv6 proxy filtering, Origin classification, and machine-readable expiry', async () => {
  const prevFetch = globalThis.fetch;
  try {
    for (const b of createBridges()) {
      // R15-P2-3: malformed public_url values MUST NOT lock out clients; scheduled refresh connects
      for (const malformedPublicUrl of ['https:bogus', 'https:///other.example', 'http://@other.example']) {
        let ticketPosts = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({ auth_required: true, version: '1.1.2', public_url: malformedPublicUrl }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-mal; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            return new Response(JSON.stringify({ ticket: `tk-mal-${ticketPosts}` }), {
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
          wsOrigin: 'https://client.example',
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-mal-${b.label}-${malformedPublicUrl.length}`;
        runtime.syncGateways([{ id: gwId, name: 'Mal', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();
        assert.equal(sockets.length, 2, `${b.label} malformed public_url "${malformedPublicUrl}": must refresh and open 2nd socket`);
        assert.notEqual(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
        sockets[1].emitOpen();
        await flushTurns();
        assert.equal(runtime.getSlot(gwId).phase, 'connected');
        runtime.dispose();
      }

      // R15-P2-4: invalid custom-scheme IPv6 origins must NOT be forwarded by httpProxy; valid IPv6 IS forwarded
      {
        const seenOrigins = [];
        globalThis.fetch = async (_url, init) => {
          const hdrs = init?.headers instanceof Headers
            ? Object.fromEntries(init.headers.entries())
            : (init?.headers ?? {});
          const originKey = Object.keys(hdrs).find((k) => k.toLowerCase() === 'origin');
          seenOrigins.push(originKey ? hdrs[originKey] : undefined);
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        };
        const bridge = b.create();
        for (const badOrigin of ['app://[dead]', 'app://[1:2:3]', 'capacitor://[:::]:8080']) {
          seenOrigins.length = 0;
          await bridge.httpProxy({
            baseUrl: 'http://127.0.0.1:18712',
            path: '/api/status',
            method: 'GET',
            headers: { Origin: badOrigin },
          });
          assert.notEqual(
            seenOrigins[0],
            badOrigin,
            `${b.label} httpProxy MUST NOT forward invalid custom Origin "${badOrigin}"`,
          );
        }
        seenOrigins.length = 0;
        await bridge.httpProxy({
          baseUrl: 'http://127.0.0.1:18712',
          path: '/api/status',
          method: 'GET',
          headers: { Origin: 'capacitor://[::1]:8080' },
        });
        assert.equal(seenOrigins[0], 'capacitor://[::1]:8080', `${b.label} httpProxy must forward valid IPv6 custom Origin`);
      }

      // R15-P2-5: "Origin verified but credentials invalid" MUST NOT latch Origin; "Origin validation failed" MUST latch WS_ORIGIN_REJECTED
      {
        // (a) Login 403 "Origin verified but credentials invalid" -> originRejected !== true
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ detail: 'Origin verified but credentials invalid' }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };
        const bridgeA = b.create();
        const loginRes = await bridgeA.authenticateGateway({
          url: 'http://127.0.0.1:18712',
          username: 'u',
          password: 'p',
        });
        assert.equal(loginRes.ok, false);
        assert.equal(loginRes.authError, true);
        assert.notEqual(loginRes.originRejected, true, `${b.label}: "Origin verified but credentials invalid" must NOT set originRejected`);

        // (b) Refresh 403 "Origin validation failed" -> latches WS_ORIGIN_REJECTED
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
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-ovf; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            if (ticketPosts === 1) {
              return new Response(JSON.stringify({ ticket: 'tk-ovf-1' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(JSON.stringify({ detail: 'Origin validation failed' }), {
              status: 403,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response('not found', { status: 404 });
        };
        const bridgeB = b.create();
        const { factory, sockets } = createFakeSocketFactory();
        const runtime = createMultiGatewayRuntime({
          getDesktopApi: () => bridgeB,
          resolvePassword: async () => 'secret',
          socketFactory: factory,
          enableHeartbeat: false,
          enableLifecycleWake: false,
        });
        const gwId = `gw-ovf-${b.label}`;
        runtime.syncGateways([{ id: gwId, name: 'OVF', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
        runtime.dispose();
      }

      // R15-P2-6: 1006 -> fresh 200 -> 1006 with ws_ticket_expired / token_expired / HTTP 401 -> WS_TICKET_REFRESH_REJECTED
      for (const expiryReason of ['ws_ticket_expired', 'token_expired', 'HTTP 401']) {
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
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-exp; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketPosts += 1;
            return new Response(JSON.stringify({ ticket: `tk-exp-${ticketPosts}` }), {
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
        const gwId = `gw-exp-${b.label}-${expiryReason.replace(/\W+/g, '_')}`;
        runtime.syncGateways([{ id: gwId, name: 'Exp', url: 'http://127.0.0.1:18712', username: 'u', enabled: true }]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await flushTurns();
        assert.equal(sockets.length, 2);
        sockets[1].emitClose(1006, expiryReason);
        await flushTurns();
        assert.equal(
          runtime.getSlot(gwId).handshakeRejection?.diagnosticCode,
          'WS_TICKET_REFRESH_REJECTED',
          `${b.label} "${expiryReason}": must preserve WS_TICKET_REFRESH_REJECTED`,
        );
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.shouldPromptReLogin, true);
        runtime.dispose();
      }
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});
