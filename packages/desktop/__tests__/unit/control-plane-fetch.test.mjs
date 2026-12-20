import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import test from 'node:test';
import {
  createControlPlaneFetch,
  normalizeProxyUrl,
  parseMacScutilProxyOutput,
  parseWindowsRegProxyOutput,
  shouldBypassControlPlaneProxy,
} from '../../dist/main/controlPlaneFetch.mjs';

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function createEphemeralSelfSignedCert() {
  const der = (tag, body) => {
    const len = body.length < 128
      ? Buffer.of(body.length)
      : body.length < 256
        ? Buffer.of(0x81, body.length)
        : Buffer.of(0x82, body.length >> 8, body.length & 255);
    return Buffer.concat([Buffer.of(tag), len, body]);
  };
  const seq = (...items) => der(0x30, Buffer.concat(items));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const alg = seq(Buffer.from('06082a8648ce3d040302', 'hex'));
  const cn = seq(der(0x31, seq(Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from('127.0.0.1')))));
  const validity = seq(der(0x17, Buffer.from('250101000000Z')), der(0x17, Buffer.from('350101000000Z')));
  const tbs = seq(Buffer.from('020101', 'hex'), alg, cn, validity, cn, spki);
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = seq(tbs, alg, der(0x03, Buffer.concat([Buffer.of(0), sig])));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64')}\n-----END CERTIFICATE-----`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

test('controlPlaneFetch parses Windows/macOS proxy configs, normalizes URLs, and evaluates NO_PROXY bypass', () => {
  const winUnified = parseWindowsRegProxyOutput([
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    127.0.0.1:7890',
    '    ProxyOverride    REG_SZ    localhost;*.internal;<local>',
  ].join('\r\n'));
  assert.equal(winUnified.enabled, true);
  assert.equal(winUnified.httpProxy, '127.0.0.1:7890');
  assert.equal(winUnified.httpsProxy, '127.0.0.1:7890');
  assert.deepEqual(winUnified.bypassList, ['localhost', '*.internal']);

  const winSplit = parseWindowsRegProxyOutput([
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443',
  ].join('\n'));
  assert.equal(winSplit.enabled, true);
  assert.equal(winSplit.httpProxy, '127.0.0.1:8080');
  assert.equal(winSplit.httpsProxy, '127.0.0.1:8443');

  const winOff = parseWindowsRegProxyOutput('    ProxyEnable    REG_DWORD    0x0\n    ProxyServer    REG_SZ    127.0.0.1:7890');
  assert.equal(winOff.enabled, false);

  const mac = parseMacScutilProxyOutput([
    '<dictionary> {',
    '  ExceptionsList : <array> {',
    '    0 : *.local',
    '    1 : 169.254/16',
    '  }',
    '  HTTPEnable : 1',
    '  HTTPPort : 7890',
    '  HTTPProxy : 127.0.0.1',
    '  HTTPSEnable : 1',
    '  HTTPSPort : 7891',
    '  HTTPSProxy : 127.0.0.1',
    '}',
  ].join('\n'));
  assert.equal(mac.enabled, true);
  assert.equal(mac.httpProxy, '127.0.0.1:7890');
  assert.equal(mac.httpsProxy, '127.0.0.1:7891');
  assert.deepEqual(mac.bypassList, ['*.local', '169.254/16']);

  assert.equal(normalizeProxyUrl('127.0.0.1:7890')?.toString(), 'http://127.0.0.1:7890/');
  assert.equal(normalizeProxyUrl('https://user:pass@proxy.local:8443')?.toString(), 'https://user:pass@proxy.local:8443/');
  assert.equal(normalizeProxyUrl('socks5://127.0.0.1:1080'), null);
  assert.equal(normalizeProxyUrl('http://[bad'), null);
  assert.equal(normalizeProxyUrl(''), null);

  const winSplitEmpty = parseWindowsRegProxyOutput([
    '    ProxyEnable    REG_DWORD    0x1',
    '    ProxyServer    REG_SZ    badpart;empty=;ftp=127.0.0.1:21;http=127.0.0.1:8080',
  ].join('\n'));
  assert.equal(winSplitEmpty.httpProxy, '127.0.0.1:8080');
  assert.equal(winSplitEmpty.httpsProxy, undefined);

  const winNoEnable = parseWindowsRegProxyOutput('ProxyServer    REG_SZ    127.0.0.1:7890');
  assert.equal(winNoEnable.enabled, false);
  assert.equal(parseWindowsRegProxyOutput('ProxyEnable    REG_DWORD    0x1').enabled, false);
  const winHttpsOnly = parseWindowsRegProxyOutput('ProxyEnable    REG_DWORD    0x1\nProxyServer    REG_SZ    https=127.0.0.1:8443');
  assert.equal(winHttpsOnly.enabled, true);
  assert.equal(winHttpsOnly.httpProxy, undefined);
  assert.equal(winHttpsOnly.httpsProxy, '127.0.0.1:8443');

  const macNoPort = parseMacScutilProxyOutput([
    '  HTTPEnable : 1',
    '  HTTPProxy : 127.0.0.1',
    '  HTTPSEnable : 1',
    '  HTTPSProxy : 127.0.0.2',
  ].join('\n'));
  assert.equal(macNoPort.httpProxy, '127.0.0.1');
  assert.equal(macNoPort.httpsProxy, '127.0.0.2');

  const macOff = parseMacScutilProxyOutput('HTTPEnable : 0\nHTTPSEnable : 0');
  assert.equal(macOff.enabled, false);

  assert.equal(shouldBypassControlPlaneProxy(new URL('http://127.0.0.1:18787/v1/me')), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('http://localhost:18787/v1/me')), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('http://[::1]:18787/v1/me')), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('http://127.0.0.1:18787/v1/me'), '', [], true), false);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://cloud.hermesflux.com/v1/me'), '*.hermesflux.com'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://hermesflux.com/v1/me'), '*.hermesflux.com'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://cloud.hermesflux.com/v1/me'), '.hermesflux.com'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://hermesflux.com/v1/me'), '.hermesflux.com'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://cloud.hermesflux.com:443/v1/me'), 'cloud.hermesflux.com:8443'), false);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://cloud.hermesflux.com:443/v1/me'), 'cloud.hermesflux.com:443'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://cloud.hermesflux.com/v1/me'), '*'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('https://cloud.hermesflux.com/v1/me'), ' , , *'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('http://cloud.hermesflux.com/v1/me'), 'cloud.hermesflux.com:80'), true);
  assert.equal(shouldBypassControlPlaneProxy(new URL('http://other.example/v1/me'), 'cloud.hermesflux.com'), false);
});

test('controlPlaneFetch routes external URLs through electronNetFetch while bypassing loopback', async () => {
  const calls = [];
  const cpFetch = createControlPlaneFetch({
    electronNetFetch: async (url) => {
      calls.push({ via: 'electron-net', url: String(url) });
      return new Response('net-ok', { status: 200 });
    },
    fallbackFetch: async (url) => {
      calls.push({ via: 'fallback', url: String(url) });
      return new Response('fb-ok', { status: 200 });
    },
    env: {},
  });

  assert.equal(await (await cpFetch('https://cloud.hermesflux.com/v1/me')).text(), 'net-ok');
  assert.equal(await (await cpFetch('http://127.0.0.1:18787/v1/me')).text(), 'fb-ok');
  assert.equal(await (await cpFetch('ftp://example.com/file')).text(), 'fb-ok');
  assert.equal(await (await cpFetch('not-a-valid-url')).text(), 'fb-ok');
  assert.deepEqual(calls, [
    { via: 'electron-net', url: 'https://cloud.hermesflux.com/v1/me' },
    { via: 'fallback', url: 'http://127.0.0.1:18787/v1/me' },
    { via: 'fallback', url: 'ftp://example.com/file' },
    { via: 'fallback', url: 'not-a-valid-url' },
  ]);
});

test('controlPlaneFetch forwards HTTP requests via env/cached-OS proxy, handles CONNECT failure/timeout/abort', async () => {
  const seen = [];
  const openConnectSockets = new Set();
  const { key, cert } = createEphemeralSelfSignedCert();
  const httpsTarget = https.createServer({ key, cert }, (req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, tunneled: true, path: req.url, body: Buffer.concat(chunks).toString('utf8') }));
    });
  });
  const httpsBase = await listenServer(httpsTarget);
  const httpsPort = new URL(httpsBase).port;

  const proxyServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({
        method: req.method,
        url: req.url,
        host: req.headers.host,
        proxyAuth: req.headers['proxy-authorization'],
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (req.url?.includes('/slow-abort')) {
        return;
      }
      if (req.url?.includes('/no-content')) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': ['a=1; Path=/', 'b=2; Path=/'],
      });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  proxyServer.on('connect', (req, socket) => {
    openConnectSockets.add(socket);
    socket.on('close', () => openConnectSockets.delete(socket));
    seen.push({ method: 'CONNECT', url: req.url, proxyAuth: req.headers['proxy-authorization'] });
    if (req.url === `127.0.0.1:${httpsPort}`) {
      const upstream = net.connect(Number(httpsPort), '127.0.0.1', () => {
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('error', () => upstream.destroy());
      openConnectSockets.add(upstream);
      upstream.on('close', () => openConnectSockets.delete(upstream));
      return;
    }
    if (req.url?.startsWith('timeout.example')) {
      // keep socket silent to trigger connect timeout
      return;
    }
    if (req.url?.startsWith('badtls.example')) {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\nNOT-TLS');
      return;
    }
    socket.write('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
    socket.end();
  });
  const proxyBase = await listenServer(proxyServer);

  try {
    let osReads = 0;
    const osProxyUrl = proxyBase.replace('http://', 'http://u:p@');
    const cpFetch = createControlPlaneFetch({
      env: {},
      allowLoopbackProxy: true,
      connectTimeoutMs: 1000,
      osProxyCacheTtlMs: 60_000,
      readOsSystemProxy: async () => {
        osReads += 1;
        return { enabled: true, httpProxy: osProxyUrl, httpsProxy: osProxyUrl, bypassList: ['bypass.example'] };
      },
      fallbackFetch: async (url) => new Response(`direct:${String(url)}`, { status: 200 }),
    });

    // 1. Cached OS proxy forwards HTTP POST + Proxy-Authorization + response headers
    const r1 = await cpFetch('http://cloud.example/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.c' }),
    });
    assert.equal(r1.status, 200);
    assert.deepEqual(await r1.json(), { ok: true });
    assert.equal(r1.headers.getSetCookie().length, 2);

    // 2. Second request reuses cached OS proxy (osReads stays 1) and handles 204
    const r2 = await cpFetch(new URL('http://cloud.example/no-content'));
    assert.equal(r2.status, 204);
    assert.equal(osReads, 1);

    // 3. Bypass list falls back to direct fetch
    assert.equal(await (await cpFetch('http://bypass.example/ping')).text(), 'direct:http://bypass.example/ping');

    // 4. CONNECT non-200 surfaces UND_ERR_CONNECT
    await assert.rejects(
      () => cpFetch('https://denied.example/v1/me'),
      (err) => err instanceof TypeError && err.cause?.code === 'UND_ERR_CONNECT',
    );

    // 5. CONNECT silent stall surfaces UND_ERR_CONNECT_TIMEOUT
    const timeoutCpFetch = createControlPlaneFetch({
      env: { HTTPS_PROXY: osProxyUrl },
      allowLoopbackProxy: true,
      connectTimeoutMs: 50,
    });
    await assert.rejects(
      () => timeoutCpFetch('https://timeout.example/v1/me'),
      (err) => err instanceof TypeError && err.cause?.code === 'UND_ERR_CONNECT_TIMEOUT',
    );

    // 5b. CONNECT 200 with invalid TLS bytes exercises head unshift + tls error path
    await assert.rejects(
      () => cpFetch('https://badtls.example/v1/me'),
      (err) => err instanceof TypeError && err.cause?.code === 'ERR_TLS_HANDSHAKE_TIMEOUT',
    );

    // 5c. Body variants (Uint8Array, ArrayBuffer, URLSearchParams)
    const rBin = await cpFetch('http://cloud.example/bin', {
      method: 'POST',
      body: new Uint8Array([65, 66]),
    });
    assert.equal(rBin.status, 200);
    const rAb = await cpFetch('http://cloud.example/ab', {
      method: 'POST',
      body: new TextEncoder().encode('cd').buffer,
    });
    assert.equal(rAb.status, 200);
    const rParams = await cpFetch('http://cloud.example/params', {
      method: 'POST',
      body: new URLSearchParams({ a: '1' }),
    });
    assert.equal(rParams.status, 200);

    // 5d. Default OS proxy path on linux returns null; current platform executes execText safely
    const linuxFetch = createControlPlaneFetch({
      platform: 'linux',
      env: {},
      fallbackFetch: async () => new Response('linux-direct', { status: 200 }),
    });
    assert.equal(await (await linuxFetch('https://cloud.example/v1/me')).text(), 'linux-direct');

    const darwinFetch = createControlPlaneFetch({
      platform: 'darwin',
      env: {},
      fallbackFetch: async () => new Response('darwin-checked', { status: 200 }),
    });
    assert.equal(typeof await (await darwinFetch('https://cloud.example/v1/me')).text(), 'string');

    const hostOsFetch = createControlPlaneFetch({
      env: {},
      fallbackFetch: async () => new Response('os-checked', { status: 200 }),
    });
    assert.equal(typeof await (await hostOsFetch('https://cloud.example/v1/me')).text(), 'string');

    // 5e. Unreachable proxy port surfaces connect error for both HTTP and CONNECT
    const closedServer = http.createServer();
    const closedUrl = await listenServer(closedServer);
    await closeServer(closedServer);
    const deadProxyFetch = createControlPlaneFetch({
      env: { FLUX_CONTROL_PLANE_PROXY: closedUrl },
      allowLoopbackProxy: true,
      connectTimeoutMs: 500,
    });
    await assert.rejects(
      () => deadProxyFetch('http://cloud.example/v1/me'),
      (err) => err instanceof TypeError,
    );
    await assert.rejects(
      () => deadProxyFetch('https://cloud.example/v1/me'),
      (err) => err instanceof TypeError,
    );

    // 5f. Real HTTPS POST over HTTP CONNECT tunnel (covers openConnectTunnel secureConnect + https.request + response)
    const tunnelCpFetch = createControlPlaneFetch({
      env: { HTTPS_PROXY: osProxyUrl },
      allowLoopbackProxy: true,
      tlsRejectUnauthorized: false,
      connectTimeoutMs: 2_000,
    });
    const httpsRes = await tunnelCpFetch(`https://127.0.0.1:${httpsPort}/v1/auth/pre-auth-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ttlSec: 300 }),
    });
    assert.equal(httpsRes.status, 200);
    assert.deepEqual(await httpsRes.json(), {
      ok: true,
      tunneled: true,
      path: '/v1/auth/pre-auth-keys',
      body: JSON.stringify({ ttlSec: 300 }),
    });

    // 5g. Request instance input + HTTP_PROXY / ALL_PROXY env fallback + osProxy.enabled=false fallback
    const httpEnvFetch = createControlPlaneFetch({
      env: { HTTP_PROXY: proxyBase },
      allowLoopbackProxy: true,
      connectTimeoutMs: 1_000,
    });
    const reqObjRes = await httpEnvFetch(new Request('http://cloud.example/req-obj'));
    assert.equal(reqObjRes.status, 200);

    const allProxyFetch = createControlPlaneFetch({
      env: { ALL_PROXY: proxyBase },
      allowLoopbackProxy: true,
      connectTimeoutMs: 1_000,
    });
    assert.equal((await allProxyFetch('http://cloud.example/all-proxy')).status, 200);

    const disabledOsEntryFetch = createControlPlaneFetch({
      env: {},
      readOsSystemProxy: async () => ({ enabled: false, bypassList: [] }),
      fallbackFetch: async () => new Response('os-disabled', { status: 200 }),
    });
    assert.equal(await (await disabledOsEntryFetch('https://cloud.example/v1/me')).text(), 'os-disabled');

    // 5h. Mid-flight AbortController abort on slow HTTP proxy request & non-Error abort reason
    const midAbort = new AbortController();
    const pendingAbort = cpFetch('http://cloud.example/slow-abort', { signal: midAbort.signal });
    queueMicrotask(() => midAbort.abort());
    await assert.rejects(() => pendingAbort, (err) => err?.name === 'AbortError');

    const abReason = new AbortController();
    abReason.abort('custom-string-reason');
    await assert.rejects(
      () => cpFetch('https://denied.example/v1/me', { signal: abReason.signal }),
      (err) => err?.name === 'AbortError',
    );

    // 5i. Unsupported Blob body fallback, unauthenticated CONNECT, and OS proxy single-scheme fallbacks
    assert.equal((await cpFetch('http://cloud.example/blob', { method: 'POST', body: new Blob(['x']) })).status, 200);
    const noAuthConnectFetch = createControlPlaneFetch({
      env: { HTTPS_PROXY: proxyBase },
      allowLoopbackProxy: true,
      connectTimeoutMs: 1_000,
    });
    await assert.rejects(
      () => noAuthConnectFetch('https://denied.example/v1/me'),
      (err) => err instanceof TypeError && err.cause?.code === 'UND_ERR_CONNECT',
    );
    const httpOnlyOsFetch = createControlPlaneFetch({
      env: {},
      allowLoopbackProxy: true,
      readOsSystemProxy: async () => ({ enabled: true, httpProxy: proxyBase, bypassList: [] }),
    });
    await assert.rejects(
      () => httpOnlyOsFetch('https://denied.example/v1/me'),
      (err) => err instanceof TypeError && err.cause?.code === 'UND_ERR_CONNECT',
    );
    const httpsOnlyOsFetch = createControlPlaneFetch({
      env: {},
      allowLoopbackProxy: true,
      readOsSystemProxy: async () => ({ enabled: true, httpsProxy: proxyBase, bypassList: [] }),
    });
    assert.equal((await httpsOnlyOsFetch('http://cloud.example/from-https-only')).status, 200);

    // 6. Pre-aborted signal rejects with AbortError immediately
    const ab = new AbortController();
    ab.abort();
    await assert.rejects(
      () => cpFetch('https://denied.example/v1/me', { signal: ab.signal }),
      (err) => err?.name === 'AbortError',
    );

    // 7. FLUX_DISABLE_SYSTEM_PROXY=1 bypasses OS proxy lookup
    let disabledOsReads = 0;
    const directFetch = createControlPlaneFetch({
      env: { FLUX_DISABLE_SYSTEM_PROXY: '1' },
      allowLoopbackProxy: true,
      readOsSystemProxy: async () => {
        disabledOsReads += 1;
        return { enabled: true, httpProxy: proxyBase, bypassList: [] };
      },
      fallbackFetch: async () => new Response('no-proxy', { status: 200 }),
    });
    assert.equal(await (await directFetch('https://cloud.example/v1/me')).text(), 'no-proxy');
    assert.equal(disabledOsReads, 0);

    const expectedAuth = `Basic ${Buffer.from('u:p', 'utf8').toString('base64')}`;
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url, 'http://cloud.example/v1/auth/login');
    assert.equal(seen[0].proxyAuth, expectedAuth);
    assert.equal(seen[0].body, JSON.stringify({ email: 'a@b.c' }));
    assert.equal(seen[2].method, 'CONNECT');
    assert.equal(seen[2].proxyAuth, expectedAuth);
  } finally {
    for (const sock of openConnectSockets) sock.destroy();
    await closeServer(proxyServer);
    await closeServer(httpsTarget);
  }
});
