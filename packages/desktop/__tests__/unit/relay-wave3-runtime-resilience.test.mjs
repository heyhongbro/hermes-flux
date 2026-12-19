import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import Module from 'node:module';
import { createRequire } from 'node:module';
import test from 'node:test';

import { RPC_SOCKET_READY_STATE } from '@hermes-flux/core';
import { createMediaResolver } from '../../dist/renderer/services/mediaResolver.mjs';
import { createMultiGatewayRuntime } from '../../dist/renderer/gateway/multiGatewayRuntime.mjs';
import { createForegroundSyncCoordinator } from '../../dist/renderer/services/foregroundSyncCoordinator.mjs';
import { createAppBootstrap } from '../../dist/renderer/bootstrap/appBootstrap.mjs';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createNodeBinaryWsTransport } from '../../dist/main/nodeBinaryWsTransport.mjs';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockRpcSocket() {
  let disposed = false;
  const sock = {
    readyState: 0,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(raw) {
      if (disposed) return;
      const msg = JSON.parse(raw);
      if (msg.method === 'ping') {
        queueMicrotask(() => {
          sock.onmessage?.({
            data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }),
          });
        });
      }
    },
    close(code = 1000, reason = '') {
      if (disposed) return;
      disposed = true;
      sock.readyState = 3;
      sock.onclose?.({ code, reason });
    },
    triggerDrop(code = 1006, reason = 'substream_drop') {
      if (disposed) return;
      disposed = true;
      sock.readyState = 3;
      sock.onclose?.({ code, reason });
    },
  };
  queueMicrotask(() => {
    if (disposed) return;
    sock.readyState = 1;
    sock.onopen?.({});
  });
  return sock;
}

test('RG-6: gateway:http-proxy with expired/4012 session refreshes ticket via connectInstance() & pre-checks Content-Length before arrayBuffer()', async () => {
  const req = createRequire(import.meta.url);
  const origLoad = Module._load;
  const origFetch = globalThis.fetch;
  const handlers = new Map();

  const electronMock = {
    protocol: { handle() {} },
    ipcMain: {
      on() {},
      removeHandler(ch) { handlers.delete(ch); },
      handle(ch, fn) { handlers.set(ch, fn); },
    },
    BrowserWindow: class {},
    shell: { openExternal: async () => {}, openPath: async () => '' },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    app: { getPath: () => process.cwd(), getVersion: () => '0.1.4' },
    safeStorage: { isEncryptionAvailable: () => false },
    clipboard: { writeText() {}, readText: () => '' },
  };

  Module._load = function (request) {
    if (request === 'electron') return electronMock;
    return origLoad.apply(this, arguments);
  };

  const ipcPath = req.resolve('../../dist/main/ipc.cjs');
  delete req.cache[ipcPath];
  try {
    const ipcMod = req(ipcPath);
    const mockWin = {
      isDestroyed: () => false,
      isFullScreen: () => false,
      isMaximized: () => false,
      webContents: { send() {}, isDestroyed: () => false },
    };
    ipcMod.registerIpcHandlers(mockWin);

    const proxyHandler = handlers.get('gateway:http-proxy');
    assert.ok(proxyHandler, 'gateway:http-proxy handler must be registered');

    // 1. Content-Length pre-check: 60MB Content-Length must reject 413 WITHOUT calling arrayBuffer()
    let arrayBufferCalled = false;
    let bodyCanceled = false;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({
        'content-type': 'image/png',
        'content-length': String(60 * 1024 * 1024),
      }),
      body: {
        cancel: async () => {
          bodyCanceled = true;
        },
      },
      arrayBuffer: async () => {
        arrayBufferCalled = true;
        return new ArrayBuffer(8);
      },
    });
    await assert.rejects(
      () => proxyHandler({}, { baseUrl: 'https://gw.example.com', path: '/api/fs/download?path=huge.png', method: 'GET' }),
      /413/,
    );
    assert.equal(arrayBufferCalled, false, 'Content-Length pre-check must reject BEFORE calling res.arrayBuffer()');
    assert.equal(bodyCanceled, true, 'Rejected oversized response body must be canceled');

    // 2. Relay URL when tunnel is not connected: gateway:http-proxy must attempt connectInstance() instead of raw "No active RelayTunnelClient"
    await assert.rejects(
      () =>
        proxyHandler(
          {},
          { baseUrl: 'https://inst_expired.relay.hermes.internal', path: '/api/status', method: 'GET' },
        ),
      /Relay account not logged in|Relay tunnel connect failed/i,
      'gateway:http-proxy must invoke relayAccountService.connectInstance() when relay client is missing/disconnected',
    );

    // 3. relay:is-tunnel-connected & relay:ping-tunnel IPC handlers respond cleanly when disconnected
    const isConnHandler = handlers.get('relay:is-tunnel-connected');
    const pingHandler = handlers.get('relay:ping-tunnel');
    assert.ok(isConnHandler && pingHandler, 'relay:is-tunnel-connected and relay:ping-tunnel must be registered');
    assert.equal(await isConnHandler({}, 'inst_expired'), false);
    const pingRes = await pingHandler({}, 'inst_expired', 1000);
    assert.deepEqual(pingRes, { ok: false, connected: false });

    // 4. gateway:http-proxy non-relay fetch error rethrows cleanly without relay retry
    globalThis.fetch = async () => {
      throw new Error('ECONNREFUSED');
    };
    await assert.rejects(
      () => proxyHandler({}, { baseUrl: 'https://gw.example.com', path: '/api/status', method: 'GET' }),
      /ECONNREFUSED/,
    );

    // 5. gateway:http-proxy serializes JSON body on POST (with noRetry) and skips body on GET
    const directCalls = [];
    globalThis.fetch = async (url, init) => {
      directCalls.push({ url: String(url), method: init?.method, headers: init?.headers || {}, body: init?.body });
      return new Response(JSON.stringify({ ok: true, method: init?.method }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const postRes = await proxyHandler(
      {},
      {
        baseUrl: 'https://gw.example.com',
        path: '/api/gateway/restart',
        method: 'POST',
        noRetry: true,
        body: { restart: true },
      },
    );
    assert.equal(postRes.method, 'POST');
    assert.equal(directCalls[0].headers['Content-Type'], 'application/json');
    assert.equal(directCalls[0].body, JSON.stringify({ restart: true }));

    const getRes = await proxyHandler(
      {},
      {
        baseUrl: 'https://gw.example.com',
        path: '/api/status',
        method: 'GET',
        body: { ignored: true },
      },
    );
    assert.equal(getRes.method, 'GET');
    assert.equal(directCalls[1].body, undefined);

    // 6. Relay URL non-idempotent POST + noRetry does not retry; cover HEAD, OPTIONS, omitted method, Relay GET+noRetry & POST
    await proxyHandler({}, { baseUrl: 'https://gw.example.com', path: '/api/status', method: 'HEAD' });
    await proxyHandler({}, { baseUrl: 'https://gw.example.com', path: '/api/status', method: 'OPTIONS' });
    await proxyHandler({}, { baseUrl: 'https://gw.example.com', path: '/api/status' });
    await assert.rejects(
      () =>
        proxyHandler(
          {},
          {
            baseUrl: 'https://inst_expired.relay.hermes.internal',
            path: '/api/gateway/restart',
            method: 'POST',
            noRetry: true,
            body: { restart: true },
          },
        ),
      /Relay account not logged in|Relay tunnel connect failed/i,
    );
    await assert.rejects(
      () =>
        proxyHandler(
          {},
          {
            baseUrl: 'https://inst_expired.relay.hermes.internal',
            path: '/api/status',
            method: 'GET',
            noRetry: true,
          },
        ),
      /Relay account not logged in|Relay tunnel connect failed/i,
    );
    await assert.rejects(
      () =>
        proxyHandler(
          {},
          {
            baseUrl: 'https://inst_expired.relay.hermes.internal',
            path: '/api/gateway/restart',
            method: 'POST',
          },
        ),
      /Relay account not logged in|Relay tunnel connect failed/i,
    );

    // 7. gateway:http-proxy extracts JSON error field when detail is absent
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: 'Custom gateway error' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      });
    await assert.rejects(
      () => proxyHandler({}, { baseUrl: 'https://gw.example.com', path: '/api/gateway/restart', method: 'POST' }),
      /HTTP 403: Custom gateway error/,
    );
  } finally {
    delete req.cache[ipcPath];
    globalThis.fetch = origFetch;
    Module._load = origLoad;
  }
});

test('RG-6b: DesktopRelayAccountService.openRpcSocket auto-reconnects disconnected Relay session before opening RPC socket', async () => {
  const storeMap = new Map();
  const store = {
    async setSecret(k, v) { storeMap.set(k, v); return true; },
    async getSecret(k) { return storeMap.get(k) ?? null; },
    async getSecretWithStatus(k) { return storeMap.has(k) ? { status: 'ok', value: storeMap.get(k) } : { status: 'missing' }; },
    getFailedDecryptKeys() { return []; },
    async deleteSecret(k) { return storeMap.delete(k); },
    async hasSecret(k) { return storeMap.has(k); },
    async listSecretKeys() { return Array.from(storeMap.keys()); },
  };

  let connected = false;
  let ticketCalls = 0;
  let openCalls = 0;
  let pingMode = 'ok';
  let throwOnFirstSend = false;
  const sentMsgs = [];
  const fakeSock = {
    readyState: RPC_SOCKET_READY_STATE.OPEN,
    onopen: null,
    onmessage: null,
    onerror: null,
    onclose: null,
    send(d) {
      if (throwOnFirstSend) {
        throwOnFirstSend = false;
        throw new Error('send_err');
      }
      sentMsgs.push(d);
    },
    close() { this.readyState = RPC_SOCKET_READY_STATE.CLOSED; },
  };
  let nextConnectGate = null;
  let nextConnectShouldFail = null;

  const svc = createDesktopRelayAccountService({
    getSecretStore: () => store,
    relayBridge: {
      manager: {
        getClient: () =>
          connected
            ? {
                isConnected: () => true,
                ping: async () => {
                  if (pingMode === 'throw') throw new Error('ping_timeout');
                  return 14;
                },
                getLastInboundActivityAt: () => 123456,
              }
            : null,
        disposeSession: () => { connected = false; return true; },
        openRpcSocketForUrl: () => {
          openCalls += 1;
          if (!connected) throw new Error('No active RelayTunnelClient');
          queueMicrotask(() => fakeSock.onopen?.({}));
          return fakeSock;
        },
      },
      registerSession: () => ({
        connect: async () => {
          if (nextConnectGate) {
            const g = nextConnectGate;
            nextConnectGate = null;
            await g.promise;
          }
          if (nextConnectShouldFail === 'reject') {
            nextConnectShouldFail = null;
            throw new Error('connect_rejected');
          }
          connected = true;
        },
      }),
      disposeAll: () => {},
    },
    accountClient: {
      login: async () => ({
        ok: true,
        user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        sessionToken: 'tok',
        expiresAtMs: Date.now() + 60_000,
      }),
      getMe: async () => ({
        ok: true,
        user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
        instances: [{ instanceId: 'inst_rpc', hostname: 'box', gwPubKeyHex: '11'.repeat(32), keyEpoch: 1, devices: [] }],
        devices: [],
      }),
      authorizeDevice: async () => ({ ok: true }),
      assignClientTicket: async () => {
        ticketCalls += 1;
        if (nextConnectShouldFail === 'not_ok') {
          nextConnectShouldFail = null;
          throw new Error('POP_UNAVAILABLE');
        }
        return {
          ok: true,
          primaryPop: { popId: 'pop-1', regionId: 'us', wsUrl: 'wss://pop1.example/ws' },
          popTicketB64: Buffer.from('tkt').toString('base64'),
        };
      },
    },
  });

  await svc.login({ email: 'u@test.com', password: 'pw' });

  // Disconnected tunnel queries + ensureConnected non-relay passthrough
  assert.equal(svc.isTunnelConnected('inst_rpc'), false);
  assert.deepEqual(await svc.pingTunnel('inst_rpc', 500), { ok: false, connected: false });
  assert.deepEqual(await svc.ensureConnected('https://direct.example.com'), { ok: true });

  // Open RPC socket while disconnected; queue sends while connecting and flush on open
  const events = [];
  const openLatch = createDeferred();
  const sid = svc.openRpcSocket('wss://inst_rpc.relay.hermes.internal/api/ws', (ev) => {
    events.push(ev);
    if (ev.kind === 'open') openLatch.resolve();
  });
  assert.ok(typeof sid === 'number' && sid > 0);
  assert.equal(svc.sendRpcSocket(sid, '{"method":"queued1"}'), true);
  await openLatch.promise;
  assert.equal(ticketCalls, 1, 'openRpcSocket must trigger connectInstance() when tunnel is disconnected');
  assert.equal(openCalls, 1);
  assert.deepEqual(sentMsgs, ['{"method":"queued1"}']);
  assert.ok(events.some((e) => e.kind === 'open'), 'RPC socket must open once tunnel reconnects');

  // Connected state: isTunnelConnected, pingTunnel ok & error, ensureConnected fast-path & forceRefreshPop
  assert.equal(svc.isTunnelConnected('inst_rpc'), true);
  const pingOk = await svc.pingTunnel('inst_rpc', 1000);
  assert.equal(pingOk.ok, true);
  assert.equal(pingOk.rttMs, 14);
  pingMode = 'throw';
  const pingErr = await svc.pingTunnel('inst_rpc', 1000);
  assert.equal(pingErr.ok, false);
  assert.equal(pingErr.connected, true);
  pingMode = 'ok';
  assert.deepEqual(await svc.ensureConnected('https://inst_rpc.relay.hermes.internal'), { ok: true });
  assert.equal(ticketCalls, 1, 'ensureConnected must reuse connected tunnel without re-assigning ticket');
  assert.deepEqual(
    await svc.ensureConnected('https://inst_rpc.relay.hermes.internal', { forceRefreshPop: true }),
    { ok: true },
  );
  assert.equal(ticketCalls, 2);

  // Close pending RPC socket before connectInstance resolves (closedEarly)
  connected = false;
  nextConnectGate = createDeferred();
  const earlyEvents = [];
  const earlySid = svc.openRpcSocket('wss://inst_rpc.relay.hermes.internal/api/ws', (ev) => earlyEvents.push(ev));
  svc.closeRpcSocket(earlySid, 1000, 'user_cancel');
  nextConnectGate.resolve();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.ok(earlyEvents.some((e) => e.kind === 'close' && e.reason === 'user_cancel'));

  // connectInstance returns ok:false -> emits error + close(1006)
  connected = false;
  nextConnectShouldFail = 'not_ok';
  const failEvents = [];
  const failLatch = createDeferred();
  svc.openRpcSocket('wss://inst_rpc.relay.hermes.internal/api/ws', (ev) => {
    failEvents.push(ev);
    if (ev.kind === 'close') failLatch.resolve();
  });
  await failLatch.promise;
  assert.ok(failEvents.some((e) => e.kind === 'error'));
  assert.ok(failEvents.some((e) => e.kind === 'close' && e.code === 1006));

  // Queued send throwing during flush stops cleanly without crashing onopen
  connected = false;
  throwOnFirstSend = true;
  const openLatch2 = createDeferred();
  const sid2 = svc.openRpcSocket('wss://inst_rpc.relay.hermes.internal/api/ws', (ev) => {
    if (ev.kind === 'open') openLatch2.resolve();
  });
  svc.sendRpcSocket(sid2, '{"method":"will_throw"}');
  await openLatch2.promise;
});

test('RG-11b: mediaResolver extracts ?path= MIME, NEVER returns *.relay.hermes.internal on origin mismatch, and caps Relay concurrency (2 mobile / 3 desktop)', async () => {
  // 1. Origin mismatch with *.relay.hermes.internal must return null (NEVER raw synthetic URL)
  const mismatchState = {
    platform: 'windows',
    gatewayUrl: 'https://inst_active.relay.hermes.internal',
    profileName: 'default',
    activeSessionId: 's1',
    messages: [],
  };
  const mismatchResolver = createMediaResolver({
    getState: () => mismatchState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      httpProxy: async () => 'data:image/png;base64,OK',
    }),
  });
  const leaked = await mismatchResolver.resolveMediaUrl(
    'https://inst_other.relay.hermes.internal/api/fs/download?path=%2Fout%2Fchart.png',
  );
  assert.equal(leaked, null, 'mediaResolver must NEVER return raw *.relay.hermes.internal on origin mismatch');

  // Empty gatewayUrl also must NOT leak *.relay.hermes.internal
  mismatchState.gatewayUrl = '';
  const leakedEmpty = await mismatchResolver.resolveMediaUrl(
    'https://inst_other.relay.hermes.internal/api/fs/download?path=%2Fout%2Fchart.png',
  );
  assert.equal(leakedEmpty, null, 'mediaResolver must NEVER return raw *.relay.hermes.internal when gatewayUrl is empty');

  // 2. ?path=... query param MIME extraction for SVG / PNG on same-origin relay URL
  mismatchState.gatewayUrl = 'https://inst_active.relay.hermes.internal';
  const svgResolver = createMediaResolver({
    getState: () => mismatchState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      httpProxy: async () => '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    }),
  });
  const svgOut = await svgResolver.resolveMediaUrl(
    'https://inst_active.relay.hermes.internal/api/fs/download?path=%2Fout%2Flogo.svg',
  );
  assert.ok(
    svgOut?.startsWith('data:image/svg+xml;base64,'),
    `Expected SVG data URL when ?path=...ends with .svg, got ${svgOut}`,
  );

  // 3. Concurrency cap: 2 on mobile (ios/android), 3 on desktop (windows/macos/linux)
  for (const [platform, expectedCap] of [
    ['ios', 2],
    ['windows', 3],
  ]) {
    let inFlight = 0;
    let peakInFlight = 0;
    const gates = [];
    const resolver = createMediaResolver({
      getState: () => ({
        platform,
        gatewayUrl: 'https://inst_cap.relay.hermes.internal',
        profileName: 'default',
        activeSessionId: 's1',
        messages: [],
      }),
      getGatewayClient: () => null,
      getDesktopApi: () => ({
        httpProxy: async () => {
          inFlight += 1;
          peakInFlight = Math.max(peakInFlight, inFlight);
          const d = createDeferred();
          gates.push(d);
          await d.promise;
          inFlight -= 1;
          return 'data:image/png;base64,AA==';
        },
      }),
    });

    const promises = Array.from({ length: 6 }, (_, i) => resolver.resolveMediaUrl(`/out/thumb-${i}.png`));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(
      peakInFlight,
      expectedCap,
      `Relay concurrency cap for ${platform} must be ${expectedCap}, got peak=${peakInFlight}`,
    );
    while (gates.length > 0 || inFlight > 0) {
      const batch = gates.splice(0, gates.length);
      for (const g of batch) g.resolve();
      await new Promise((r) => setTimeout(r, 5));
    }
    const results = await Promise.all(promises);
    assert.equal(results.every((r) => r === 'data:image/png;base64,AA=='), true);
    assert.equal(peakInFlight, expectedCap);
  }
});

test('RG-12a: 1500ms Relay cold-connect + 80ms /api/status succeeds (not killed by 1200ms singleProbeTimeoutMs)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const waitMockDelay = (ms) => {
    const d = createDeferred();
    setTimeout(() => d.resolve(), ms);
    return d.promise;
  };
  const desktopApi = {
    relayConnectInstance: async () => {
      await waitMockDelay(1500);
      return { ok: true, gatewayUrl: 'https://inst_slow_cold.relay.hermes.internal' };
    },
    authenticateGateway: async (input) => {
      if (input.url.includes('192.168.1.99')) {
        return { ok: false, message: 'ECONNREFUSED', latency: 5 };
      }
      await waitMockDelay(80);
      return { ok: true, ticket: 'tkt_ok', latency: 80, installId: 'inst_slow_1', version: '1.0.0' };
    },
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => desktopApi,
    resolvePassword: async () => 'pw',
    enableHeartbeat: false,
    enableLifecycleWake: false,
    socketFactory: () => createMockRpcSocket(),
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw_slow_relay',
        name: 'SlowRelay',
        url: 'http://192.168.1.99:9119',
        username: 'admin',
        profileName: 'default',
        installId: 'inst_slow_1',
        routePolicy: 'auto',
        endpoints: [{ id: 'ep1', kind: 'lan', url: 'http://192.168.1.99:9119', enabled: true }],
        relay: { instanceId: 'inst_slow_cold', gwPubKey: '11'.repeat(32) },
      },
    ]);

    const connectP = runtime.connectGateway('gw_slow_relay');
    const flushMicrotasks = async () => {
      for (let k = 0; k < 12; k += 1) await Promise.resolve();
    };
    // Advance through 1500ms cold-connect + warmup + 3x80ms samples + handshake
    await flushMicrotasks();
    for (let i = 0; i < 35; i += 1) {
      t.mock.timers.tick(100);
      await flushMicrotasks();
    }
    const ok = await connectP;
    assert.equal(ok, true, '1500ms Relay cold-connect + 80ms /api/status must succeed and not be killed by 1200ms probe');
    assert.equal(runtime.getHealthSummary().slots[0].activeRouteKind, 'relay');
  } finally {
    runtime.dispose();
    t.mock.timers.reset();
  }
});

test('RG-12b: RPC substream drop with live Relay tunnel does NOT set forceRefreshPop / ban POP; 4012 tunnel close DOES', async () => {
  const relayCalls = [];
  const sockets = [];
  let tunnelConnected = true;

  const desktopApi = {
    relayIsTunnelConnected: () => tunnelConnected,
    relayConnectInstance: async (input) => {
      relayCalls.push(input);
      tunnelConnected = true;
      return { ok: true, gatewayUrl: 'https://inst_live.relay.hermes.internal' };
    },
    authenticateGateway: async () => ({
      ok: true,
      ticket: 'tkt_live',
      latency: 40,
      installId: 'inst_live_1',
      version: '1.0.0',
    }),
  };

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => desktopApi,
    resolvePassword: async () => 'pw',
    enableHeartbeat: false,
    enableLifecycleWake: false,
    socketFactory: () => {
      const s = createMockRpcSocket();
      sockets.push(s);
      return s;
    },
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw_live_relay',
        name: 'LiveRelay',
        url: 'https://inst_live.relay.hermes.internal',
        username: 'admin',
        profileName: 'default',
        routePolicy: 'relay-only',
        relay: { instanceId: 'inst_live', gwPubKey: '11'.repeat(32) },
      },
    ]);

    assert.equal(await runtime.connectGateway('gw_live_relay'), true);
    const beforeSubstreamDrop = relayCalls.length;

    // Substream drop (1006) while tunnel is STILL connected -> must NOT set forceRefreshPop
    tunnelConnected = true;
    sockets.at(-1).triggerDrop(1006, 'ws_substream_reset');
    assert.equal(await runtime.connectGateway('gw_live_relay'), true);
    assert.equal(
      relayCalls[beforeSubstreamDrop]?.forceRefreshPop,
      undefined,
      'RPC substream drop with live Relay tunnel must NOT set forceRefreshPop=true',
    );

    // Actual tunnel/POP failure (4012 GATEWAY_MIGRATED / tunnel disconnected) -> MUST set forceRefreshPop=true
    const before4012 = relayCalls.length;
    tunnelConnected = false;
    sockets.at(-1).triggerDrop(4012, 'GATEWAY_MIGRATED');
    assert.equal(await runtime.connectGateway('gw_live_relay'), true);
    assert.equal(
      relayCalls[before4012]?.forceRefreshPop,
      true,
      'Actual 4012 tunnel failure must set forceRefreshPop=true',
    );

    // Explicit reconnectGateway: live tunnel skips forceRefreshPop unless user manually disconnected
    const beforeReconnLive = relayCalls.length;
    tunnelConnected = true;
    assert.equal(await runtime.reconnectGateway('gw_live_relay'), true);
    assert.equal(relayCalls[beforeReconnLive]?.forceRefreshPop, undefined);

    // After manual disconnectGateway, reconnectGateway MUST forceRefreshPop even if tunnel stayed open (allows 409 re-auth)
    runtime.disconnectGateway('gw_live_relay', true);
    const beforeManualReconn = relayCalls.length;
    tunnelConnected = true;
    assert.equal(await runtime.reconnectGateway('gw_live_relay'), true);
    assert.equal(
      relayCalls[beforeManualReconn]?.forceRefreshPop,
      true,
      'Manual disconnect followed by reconnectGateway must set forceRefreshPop=true',
    );

    const beforeReconnDead = relayCalls.length;
    tunnelConnected = false;
    assert.equal(await runtime.reconnectGateway('gw_live_relay'), true);
    assert.equal(relayCalls[beforeReconnDead]?.forceRefreshPop, true);
  } finally {
    runtime.dispose();
  }
});

test('RG-12d: multiGatewayRuntime checkSlotTunnelActivity delegates to relayPingTunnel on relay slots and skips direct slots', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  const pingCalls = [];
  let pingResult = { ok: true, connected: true, rttMs: 22, lastInboundActivityAt: Date.now() };
  let includePingFn = true;
  let silentPing = false;

  const runtime = createMultiGatewayRuntime({
    getDesktopApi: () => ({
      ...(includePingFn
        ? {
            relayPingTunnel: async (instanceId) => {
              pingCalls.push(instanceId);
              return pingResult;
            },
          }
        : {}),
      relayConnectInstance: async () => ({
        ok: true,
        gatewayUrl: 'https://inst_hb.relay.hermes.internal',
      }),
      authenticateGateway: async () => ({
        ok: true,
        ticket: 'tkt_hb',
        latency: 20,
        installId: 'inst_hb_1',
        version: '1.0.0',
      }),
    }),
    resolvePassword: async () => 'pw',
    enableHeartbeat: true,
    enableLifecycleWake: false,
    socketFactory: () => {
      let pings = 0;
      const sock = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send(raw) {
          const msg = JSON.parse(raw);
          if (msg.method === 'ping') {
            pings += 1;
            if (pings === 1 || !silentPing) {
              queueMicrotask(() => {
                sock.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }) });
              });
            }
          }
        },
        close(code = 1000, reason = '') {
          sock.readyState = 3;
          sock.onclose?.({ code, reason });
        },
      };
      queueMicrotask(() => {
        sock.readyState = 1;
        sock.onopen?.({});
      });
      return sock;
    },
  });

  try {
    runtime.syncGateways([
      {
        id: 'gw_hb_relay',
        name: 'HbRelay',
        url: 'https://inst_hb.relay.hermes.internal',
        username: 'admin',
        profileName: 'default',
        routePolicy: 'relay-only',
        relay: { instanceId: 'inst_hb', gwPubKey: '11'.repeat(32) },
      },
      {
        id: 'gw_hb_direct',
        name: 'HbDirect',
        url: 'http://127.0.0.1:9119',
        username: 'admin',
        profileName: 'default',
        routePolicy: 'direct-only',
      },
    ]);

    assert.equal(await runtime.connectGateway('gw_hb_relay'), true);
    assert.equal(await runtime.connectGateway('gw_hb_direct'), true);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    silentPing = true;

    // Trigger heartbeat timeout on both slots -> relay slot (20s+10s) invokes relayPingTunnel (deferral #1), direct slot (15s+5s) returns connected:false
    pingResult = { ok: true, connected: true, rttMs: 22, lastInboundActivityAt: Date.now() };
    t.mock.timers.tick(20_000);
    t.mock.timers.tick(10_000);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    assert.ok(pingCalls.includes('inst_hb'), 'Relay slot heartbeat watchdog must invoke relayPingTunnel');

    // Second heartbeat timeout with ok:false, no rttMs/lastInboundActivityAt
    pingResult = { ok: false, connected: false };
    t.mock.timers.tick(10_000);
    t.mock.timers.tick(10_000);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();

    // Missing relayPingTunnel path
    includePingFn = false;
    silentPing = false;
    assert.equal(await runtime.connectGateway('gw_hb_relay'), true);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    silentPing = true;
    t.mock.timers.tick(20_000);
    t.mock.timers.tick(10_000);
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  } finally {
    runtime.dispose();
    t.mock.timers.reset();
  }
});

test('RG-12c: Triple-trigger mobile resume coalesces to 1 wake & syncing pill exits when core sync finishes even if loadFileTree stalls 5s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });

  // 1. Triple-trigger mobile resume coalescing in appBootstrap
  const savedDoc = globalThis.document;
  const savedWin = globalThis.window;
  const winListeners = new Map();
  const docListeners = new Map();
  const addTo = (m, k, fn) => { if (!m.has(k)) m.set(k, []); m.get(k).push(fn); };
  const remFrom = (m, k, fn) => { const a = m.get(k); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } };
  const emit = (m, k, ev = {}) => { for (const fn of [...(m.get(k) ?? [])]) fn(ev); };

  globalThis.document = {
    visibilityState: 'visible',
    documentElement: { dataset: {} },
    addEventListener: (k, fn) => addTo(docListeners, k, fn),
    removeEventListener: (k, fn) => remFrom(docListeners, k, fn),
  };
  globalThis.window = {
    addEventListener: (k, fn) => addTo(winListeners, k, fn),
    removeEventListener: (k, fn) => remFrom(winListeners, k, fn),
  };

  const wakes = [];
  try {
    const boot = createAppBootstrap({
      getState: () => ({ isStreaming: false, lang: 'en', theme: 'light' }),
      render: () => {},
      getDesktopApi: () => ({}),
      getGatewayClient: () => null,
      connect: async () => {},
      restoreCacheToState: () => {},
      refreshProfilesFromServer: async () => {},
      onWakeOrRetry: (reason) => wakes.push(reason),
      syncSystemWindow: async () => {},
      fontPreferences: { ui: 'system', mono: 'system', scale: 1 },
      logBoot: () => {},
    });
    const cleanup = boot.setupGlobalEventListeners();

    // Simulate mobile triple-trigger resume storm within 30ms
    emit(winListeners, 'hermes-mobile-resume');
    t.mock.timers.tick(10);
    emit(docListeners, 'visibilitychange');
    t.mock.timers.tick(10);
    emit(winListeners, 'focus');
    t.mock.timers.tick(500);

    assert.equal(wakes.length, 1, `Triple-trigger mobile resume must coalesce to 1 wake, got ${JSON.stringify(wakes)}`);
    cleanup();
  } finally {
    globalThis.document = savedDoc;
    globalThis.window = savedWin;
  }

  // 2. foregroundSyncCoordinator exits syncing as soon as core sync finishes even if loadFileTree stalls 5s
  const fileTreeDeferred = createDeferred();
  let fileTreeCalled = false;
  const state = {
    gatewayConnected: true,
    manualDisconnected: false,
    connectionAuthError: false,
    connectionPhase: 'connected',
    activeFocus: { type: 'session', sessionId: 'sess-1' },
    activeSessionId: 'sess-1',
    isSettingsOpen: false,
    inspectorCollapsed: false,
    settingsSection: 'general',
    messages: [],
  };

  const coord = createForegroundSyncCoordinator({
    getState: () => state,
    render: () => {},
    fetchProfiles: async () => {},
    fetchSessions: async () => {},
    fetchGroupRooms: async () => {},
    prefetchSlashCatalog: async () => {},
    fetchModelOptions: async () => {},
    fetchProjects: async () => {},
    refreshActiveSession: async () => {},
    refreshGroupRoomLog: async () => {},
    openBotChat: async () => {},
    getActiveViewContext: () => ({
      isMobile: true,
      mobilePane: 'inspector',
      homeTab: 'chats',
      botSubpage: null,
      settingsOpen: false,
      settingsSubpage: null,
    }),
    hasUnsavedBotDrafts: () => false,
    refreshInspectorView: async () => {
      fileTreeCalled = true;
      const stallTimer = createDeferred();
      setTimeout(() => stallTimer.resolve(), 5_000);
      await stallTimer.promise;
      await fileTreeDeferred.promise;
    },
    syncedFlashMs: 1100,
  });

  try {
    const syncPromise = coord.syncOnConnected('reconnected');
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await syncPromise;

    assert.equal(fileTreeCalled, true, 'background inspector refresh must still be kicked off');
    assert.equal(
      state.connectionPhase,
      'synced',
      `syncing pill must exit immediately after core sync finishes even while loadFileTree is stalled 5s (got ${state.connectionPhase})`,
    );
    t.mock.timers.tick(1200);
    assert.equal(state.connectionPhase, 'connected');
  } finally {
    fileTreeDeferred.resolve();
    coord.dispose();
    t.mock.timers.reset();
  }
});

test('Part A.4: createNodeBinaryWsTransport O(N) receive buffer handles 2000 binary frames cleanly', async () => {
  const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  const makeServerFrame = (payload) => {
    const len = payload.length;
    const hdr = len < 126
      ? Buffer.from([0x82, len])
      : Buffer.from([0x82, 126, (len >> 8) & 0xff, len & 0xff]);
    return Buffer.concat([hdr, payload]);
  };

  const upgradedSocks = [];
  const server = http.createServer();
  server.on('upgrade', (req, sock) => {
    upgradedSocks.push(sock);
    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
    sock.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const payload = Buffer.alloc(1024, 0x7b);
    const chunks = [];
    for (let i = 0; i < 2000; i += 1) {
      chunks.push(makeServerFrame(payload));
    }
    const all = Buffer.concat(chunks);
    // Feed in 4096-byte slices to force cross-chunk framing
    for (let off = 0; off < all.length; off += 4096) {
      sock.write(all.subarray(off, Math.min(off + 4096, all.length)));
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const ws = createNodeBinaryWsTransport(`ws://127.0.0.1:${port}/ws`);
    const t0 = performance.now();
    let count = 0;
    await new Promise((resolve, reject) => {
      ws.onBinaryMessage((data) => {
        if (data.length !== 1024 || data[0] !== 0x7b) {
          reject(new Error('Corrupted WS payload'));
          return;
        }
        count += 1;
        if (count === 2000) resolve();
      });
      ws.onError(reject);
    });
    const elapsed = performance.now() - t0;
    assert.equal(count, 2000);
    assert.ok(elapsed < 1000, `2000 WS binary frames must parse cleanly in O(N), got ${elapsed.toFixed(1)}ms`);
    ws.close(1000, 'done');
  } finally {
    for (const s of upgradedSocks) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
