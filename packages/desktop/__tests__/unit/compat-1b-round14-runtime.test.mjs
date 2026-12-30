/**
 * Subtask 1B Round 14 runtime regression tests (Salt Lake City VPS Live Findings — Compiled Desktop IPC & Mobile Capacitor) —
 * VPS-1B-06 Vector B (HTTP 403 webapp.public_url on /api/auth/ws-ticket -> 0 sockets, WS_ORIGIN_REJECTED latched across wakeSlot & unchanged syncGateways, Desktop/Mobile UI rendered),
 * VPS-1B-06 Vector A (Path A1 observable client Origin 0-retry & Path A2 post-fresh-ticket-200 -> 2nd-1006 -> WS_ORIGIN_REJECTED, Desktop/Mobile UI rendered),
 * VPS-1B-05 SubA (valid cookie single ticket refresh -> CONNECTED) & SubB (HTTP 401 -> WS_TICKET_REFRESH_REJECTED) controls.
 * (packages/desktop/__tests__/unit/compat-1b-round14-runtime.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, '../..');

import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createCapacitorPlatformBridge } from '../../../mobile/dist/capacitor-bridge.mjs';
import { GatewaySettingsPanel, setLocale } from '@hermes-flux/ui';
import { MobileGatewayListCard } from '../../../ui/dist/components-react/settings/GatewayMobileViews.js';

const REAL_UPSTREAM_ORIGIN_403_BODY = JSON.stringify({
  detail:
    "Cookie-authenticated writes must come from the Webapp's own origin. Behind a reverse proxy, set webapp.public_url to the URL the browser uses.",
});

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
        // gate-degrade: fake socket fixture ignores non-JSON test frames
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

function assertOriginNoticeRenderedInDesktopAndMobile(gatewayId, url, decision) {
  const item = {
    id: gatewayId,
    name: 'VPS Gateway',
    url,
    routeKind: 'direct',
    enabled: true,
    status: 'offline',
    connected: false,
    authError: false,
    reason: decision.diagnosticCode,
    handshakeRejection: decision,
  };

  for (const locale of ['en-US', 'zh-CN']) {
    setLocale(locale);
    const desktopHtml = renderToStaticMarkup(
      React.createElement(GatewaySettingsPanel, {
        snapshot: {
          isOpen: true,
          section: 'gateway',
          connectionStatus: 'offline',
          connectionError: null,
          url,
          username: 'admin',
          hasStoredPassword: true,
          authRequired: true,
          gateways: [item],
          selectedGatewayId: gatewayId,
          defaultGatewayId: gatewayId,
          projects: [],
          activeProjectId: null,
          profileName: 'default',
        },
        gateway: {
          draft: { url, username: 'admin', password: '' },
          dirty: false,
          saving: false,
          error: null,
          savedNotice: false,
          onChange: () => {},
          onSave: async () => ({ ok: true }),
        },
        actions: {},
      }),
    );
    const mobileHtml = renderToStaticMarkup(
      React.createElement(MobileGatewayListCard, {
        gateways: [item],
        optimisticEnabled: {},
        canToggleEnabled: true,
        onSelectGateway: () => {},
        onToggleEnabled: () => {},
        renderRecoveryAction: () => null,
        gatewayFeedback: (s) => s,
      }),
    );

    const originCopyRe = locale === 'zh-CN' ? /Origin|代理|来源/i : /Origin|proxy/i;
    for (const [surface, html] of [
      ['desktop', desktopHtml],
      ['mobile', mobileHtml],
    ]) {
      assert.ok(
        html.includes(`data-testid="gateway-handshake-notice-${gatewayId}"`),
        `${surface} (${locale}) must render GatewayHandshakeNotice`,
      );
      assert.ok(
        html.includes('data-handshake-cause="origin-rejected"'),
        `${surface} (${locale}) must set data-handshake-cause="origin-rejected"`,
      );
      assert.ok(
        originCopyRe.test(html),
        `${surface} (${locale}) must mention Origin/proxy guidance`,
      );
      assert.ok(
        !/WS_[A-Z_]+/.test(html),
        `${surface} (${locale}) must NOT leak raw WS_* diagnostic code`,
      );
    }
  }
}

test('VPS-1B-06 Vector B (Desktop & Mobile): HTTP 403 webapp.public_url on /api/auth/ws-ticket opens 0 sockets, latches WS_ORIGIN_REJECTED across wakeSlot & syncGateways, and renders localized UI', async () => {
  const prevFetch = globalThis.fetch;
  try {
    for (const b of createBridges()) {
      let wsTicketCalls = 0;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          return new Response(
            JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-vps-b' }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'set-cookie': 'hermes_session=sess-b; Path=/; HttpOnly',
            },
          });
        }
        if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
          wsTicketCalls += 1;
          return new Response(REAL_UPSTREAM_ORIGIN_403_BODY, {
            status: 403,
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
      const gwId = `gw-vps-b-${b.label}`;
      const gwUrl = 'http://127.0.0.1:18712';
      const gwList = [{ id: gwId, name: 'VPS-B', url: gwUrl, username: 'admin', enabled: true }];
      runtime.syncGateways(gwList);
      await runtime.connectGateway(gwId);

      assert.equal(wsTicketCalls, 1, `${b.label}: should attempt /api/auth/ws-ticket once`);
      assert.equal(sockets.length, 0, `${b.label}: Vector B MUST open 0 WebSockets`);
      const slot = runtime.getSlot(gwId);
      assert.equal(slot.phase, 'offline');
      assert.equal(
        slot.handshakeRejection?.diagnosticCode,
        'WS_ORIGIN_REJECTED',
        `${b.label}: Vector B must latch WS_ORIGIN_REJECTED`,
      );
      assert.equal(slot.handshakeRejection?.cause, 'origin-rejected');
      assert.equal(slot.handshakeRejection?.shouldStopAutoReconnect, true);
      assert.equal(slot.handshakeRejection?.shouldPromptReLogin, false);
      assert.equal(slot.handshakeRejection?.shouldPromptLaunchToken, false);

      await runtime.wakeSlot(gwId, 'online');
      assert.equal(sockets.length, 0, `${b.label}: wakeSlot(online) must NOT bypass Vector B latch`);
      assert.equal(wsTicketCalls, 1, `${b.label}: wakeSlot(online) must NOT re-call /api/auth/ws-ticket`);

      runtime.syncGateways(gwList);
      assert.equal(
        runtime.getSlot(gwId).handshakeRejection?.diagnosticCode,
        'WS_ORIGIN_REJECTED',
        `${b.label}: unchanged syncGateways must NOT clear WS_ORIGIN_REJECTED latch`,
      );

      assertOriginNoticeRenderedInDesktopAndMobile(gwId, gwUrl, slot.handshakeRejection);
      runtime.dispose();
    }
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('VPS-1B-06 Vector A (Path A1 0-retry & Path A2 post-fresh-ticket 1006) + VPS-1B-05 SubA/SubB controls on Desktop & Mobile', async () => {
  const prevFetch = globalThis.fetch;
  const prevLocationDesc = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const setMockOrigin = (origin) => {
    if (origin === undefined) {
      if (prevLocationDesc) {
        Object.defineProperty(globalThis, 'location', prevLocationDesc);
      } else {
        delete globalThis.location;
      }
      return;
    }
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      writable: true,
      value: { origin },
    });
  };

  try {
    for (const b of createBridges()) {
      // --- Path A1(a): status reports public_url differing from observable location.origin -> 0 retries ---
      {
        setMockOrigin('http://invalid-origin.example');
        let ticketMints = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({
                auth_required: true,
                version: '1.1.2',
                install_id: 'inst-a1a',
                public_url: 'http://127.0.0.1.nip.io:18712',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-a1a; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketMints += 1;
            return new Response(JSON.stringify({ ticket: `tk-a1a-${ticketMints}` }), {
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
        const gwId = `gw-a1a-${b.label}`;
        runtime.syncGateways([
          { id: gwId, name: 'A1a', url: 'http://127.0.0.1.nip.io:18712', username: 'admin', enabled: true },
        ]);
        await runtime.connectGateway(gwId);
        assert.equal(sockets.length, 1);
        sockets[0].emitClose(1006, '');
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));

        assert.equal(sockets.length, 1, `${b.label} A1(a): must perform 0 WS retries`);
        assert.equal(ticketMints, 1, `${b.label} A1(a): must not mint a 2nd ticket`);
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
        runtime.dispose();
        setMockOrigin(undefined);
      }

      // --- Path A1(b): distinct observable location.origin probed with Origin header -> upstream 403 -> 0 retries ---
      {
        setMockOrigin('http://invalid-origin.example');
        let wsTicketOriginProbes = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          const hdrs = init?.headers && typeof init.headers === 'object' ? init.headers : {};
          const originHdr =
            typeof hdrs.get === 'function' ? hdrs.get('Origin') : hdrs.Origin ?? hdrs.origin ?? '';
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-a1b' }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-a1b; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            if (originHdr === 'http://invalid-origin.example') {
              wsTicketOriginProbes += 1;
              return new Response(REAL_UPSTREAM_ORIGIN_403_BODY, {
                status: 403,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(JSON.stringify({ ticket: 'tk-a1b-1' }), {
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
        const gwId = `gw-a1b-${b.label}`;
        runtime.syncGateways([
          { id: gwId, name: 'A1b', url: 'http://127.0.0.1.nip.io:18712', username: 'admin', enabled: true },
        ]);
        await runtime.connectGateway(gwId);
        assert.equal(sockets.length, 1);
        sockets[0].emitClose(1006, '');
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));

        assert.equal(wsTicketOriginProbes, 1, `${b.label} A1(b): must probe distinct client Origin`);
        assert.equal(sockets.length, 1, `${b.label} A1(b): must perform 0 WS retries`);
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_ORIGIN_REJECTED');
        runtime.dispose();
        setMockOrigin(undefined);
      }

      // --- Path A2: no observable location.origin, ws-ticket returns 200 fresh ticket, 2nd WS STILL 1006 while GET /api/status stays 200 -> WS_ORIGIN_REJECTED ---
      {
        setMockOrigin(undefined);
        let passwordLogins = 0;
        let ticketMints = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-a2' }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            passwordLogins += 1;
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-a2; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketMints += 1;
            return new Response(JSON.stringify({ ticket: `tk-a2-${ticketMints}` }), {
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
        const gwId = `gw-a2-${b.label}`;
        const gwUrl = 'http://127.0.0.1.nip.io:18712';
        runtime.syncGateways([
          { id: gwId, name: 'A2', url: gwUrl, username: 'admin', enabled: true },
        ]);
        await runtime.connectGateway(gwId);
        assert.equal(sockets.length, 1);

        sockets[0].emitClose(1006, '');
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        assert.equal(sockets.length, 2, `${b.label} A2: should retry once with fresh ticket`);
        assert.equal(passwordLogins, 1);
        assert.equal(ticketMints, 2);

        sockets[1].emitClose(1006, '');
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));

        const slot = runtime.getSlot(gwId);
        assert.equal(slot.phase, 'offline');
        assert.equal(
          slot.handshakeRejection?.diagnosticCode,
          'WS_ORIGIN_REJECTED',
          `${b.label} A2: pre-accept 1006 after brand-new 200 ticket + 200 status must latch WS_ORIGIN_REJECTED`,
        );
        assert.equal(slot.handshakeRejection?.cause, 'origin-rejected');
        assert.equal(slot.handshakeRejection?.shouldPromptReLogin, false);

        await runtime.wakeSlot(gwId, 'online');
        assert.equal(sockets.length, 2, `${b.label} A2: wakeSlot(online) must keep WS_ORIGIN_REJECTED latched`);
        assertOriginNoticeRenderedInDesktopAndMobile(gwId, gwUrl, slot.handshakeRejection);
        runtime.dispose();
      }

      // --- VPS-1B-05 SubA control: expired ticket + valid cookie -> 1 refresh -> WS #2 CONNECTED ---
      {
        setMockOrigin(undefined);
        let passwordLogins = 0;
        let ticketMints = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-05a' }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            passwordLogins += 1;
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-05a; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketMints += 1;
            return new Response(JSON.stringify({ ticket: `tk-05a-${ticketMints}` }), {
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
        const gwId = `gw-05a-${b.label}`;
        runtime.syncGateways([
          { id: gwId, name: '05A', url: 'http://127.0.0.1.nip.io:18712', username: 'admin', enabled: true },
        ]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));
        assert.equal(sockets.length, 2);
        sockets[1].emitOpen();
        await new Promise((r) => setImmediate(r));
        assert.equal(runtime.getSlot(gwId).connected, true);
        assert.equal(runtime.getSlot(gwId).handshakeRejection, undefined);
        assert.equal(passwordLogins, 1);
        assert.equal(ticketMints, 2);
        runtime.dispose();
      }

      // --- VPS-1B-05 SubB control: expired session cookie -> ws-ticket 401 -> WS_TICKET_REFRESH_REJECTED ---
      {
        setMockOrigin(undefined);
        let ticketMints = 0;
        globalThis.fetch = async (url, init) => {
          const u = String(url);
          if (u.endsWith('/api/status')) {
            return new Response(
              JSON.stringify({ auth_required: true, version: '1.1.2', install_id: 'inst-05b' }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            );
          }
          if (u.endsWith('/auth/password-login') && init?.method === 'POST') {
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'content-type': 'application/json', 'set-cookie': 'hermes_session=s-05b; Path=/' },
            });
          }
          if (u.endsWith('/api/auth/ws-ticket') && init?.method === 'POST') {
            ticketMints += 1;
            if (ticketMints === 1) {
              return new Response(JSON.stringify({ ticket: 'tk-05b-1' }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(JSON.stringify({ error: 'unauthenticated', detail: 'Unauthorized' }), {
              status: 401,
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
        const gwId = `gw-05b-${b.label}`;
        runtime.syncGateways([
          { id: gwId, name: '05B', url: 'http://127.0.0.1.nip.io:18712', username: 'admin', enabled: true },
        ]);
        await runtime.connectGateway(gwId);
        sockets[0].emitClose(1006, '');
        await new Promise((r) => setImmediate(r));
        await new Promise((r) => setImmediate(r));

        assert.equal(sockets.length, 1);
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.diagnosticCode, 'WS_TICKET_REFRESH_REJECTED');
        assert.equal(runtime.getSlot(gwId).handshakeRejection?.shouldPromptReLogin, true);
        await runtime.wakeSlot(gwId, 'online');
        assert.equal(sockets.length, 1);
        runtime.dispose();
      }
    }
  } finally {
    setMockOrigin(undefined);
    globalThis.fetch = prevFetch;
  }
});
