import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachGatewayWsProxy } from '../lib/ws-proxy.mjs';
import { createRelayBrowserBridge } from '../lib/relay-browser-bridge.mjs';

/**
 * 浏览器直跑服务鉴权链路的真实子进程集成测试
 *
 * 【设计意图 (Why)】
 * 浏览器直跑模式下，密码由用户在连接面板输入并经 PAL 桥透传到 /__gw/auth。本测试以本地
 * 假网关 + 真实子进程启动 start-browser-live.mjs，物理验证「登录 → Set-Cookie → 换 ticket
 * → REST 代理透传 X-WS-Ticket」全链路，杜绝仅靠源码文本断言的假安全。
 *
 * 【防范的历史坑 (Pitfall)】
 * 旧实现丢弃前端传入的凭据、改用空密码环境变量预登录，导致 /auth/password-login 401、
 * sessionCookie 为空、/api/auth/ws-ticket 401 no_cookie；且 ticket 为空时仍返回 ok:true，
 * 把鉴权失败伪装成成功，前端拼出不带 ticket 的 WS URL 被网关拒绝握手。
 *
 * 【约束与规则 (Rules)】
 * 端口全部由内核动态分配（listen(0)），禁止硬编码；退出钩子必须 kill 子进程并销毁 stdio
 * 管道、关闭假网关，防止残留句柄卡死 runner；失败分支必须断言 ok:false，禁止接受静默降级。
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.resolve(__dirname, '../start-browser-live.mjs');

function readBody(req) {
  return new Promise((resolve) => {
    let buf = '';
    req.on('data', (d) => { buf += d; });
    req.on('end', () => { try { resolve(buf ? JSON.parse(buf) : {}); } catch { resolve({}); } });
  });
}

function listenDynamic(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function freePort() {
  const probe = http.createServer((_req, res) => res.end());
  const port = await listenDynamic(probe);
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForServer(baseUrl, child, deadlineMs = 15000) {
  const deadline = Date.now() + deadlineMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Live Server 提前退出，code=${child.exitCode}`);
    try {
      const res = await fetch(`${baseUrl}/`);
      if (res.ok) return;
    } catch { /* 尚未监听，继续轮询 */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Live Server 启动超时');
}

test('浏览器直跑 /__gw/auth 凭据透传与失败显式化', { timeout: 40000 }, async (t) => {
  const seen = { login: [], ticket: [], proxy: [], wsUpgrade: [] };
  const activeWsSockets = new Set();

  const gateway = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const body = req.method === 'POST' ? await readBody(req) : {};
    const send = (status, obj, extra = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
      res.end(JSON.stringify(obj));
    };

    if (url.pathname.endsWith('/api/status')) {
      return send(200, {
        auth_required: !url.pathname.includes('noauth'),
        version: '0.23.2',
        install_id: 'inst-mock-uuid-1234',
      });
    }

    if (url.pathname === '/auth/password-login') {
      seen.login.push({ body, headers: req.headers });
      if (body.password !== 'correct-horse') return send(401, { detail: 'Invalid credentials' });
      if (body.username === 'no-cookie') return send(200, { ok: true });
      const cookie = body.username === 'no-ticket'
        ? 'session=sid-empty'
        : body.username === 'ticket-401'
          ? 'session=sid-expired'
          : 'session=sid-42';
      return send(200, { ok: true }, { 'Set-Cookie': `${cookie}; Path=/; HttpOnly` });
    }

    if (url.pathname === '/api/auth/ws-ticket') {
      seen.ticket.push({ headers: req.headers });
      if (req.headers.cookie === 'session=sid-empty') return send(200, {});
      if (req.headers.cookie === 'session=sid-expired') {
        return send(401, { error: 'unauthenticated', reason: 'expired' });
      }
      if (req.headers.cookie !== 'session=sid-42') {
        return send(401, { error: 'unauthenticated', reason: 'no_cookie' });
      }
      return send(200, { ticket: 'TICKET-XYZ' });
    }

    if (url.pathname === '/api/probe') {
      seen.proxy.push({ headers: req.headers, method: req.method });
      return send(200, { reached: true });
    }

    if (url.pathname === '/api/fs/download') {
      const dlTarget = url.searchParams.get('path') || '';
      if (dlTarget.endsWith('app.css')) {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        return res.end('body{margin:0}');
      }
      if (dlTarget.endsWith('voice.mp3')) {
        res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
        return res.end(Buffer.from('ID3MP3'));
      }
      if (dlTarget.endsWith('ui.woff2')) {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        return res.end(Buffer.from('wOF2TEST'));
      }
    }

    if (url.pathname === '/api/fs/redirect-trap') {
      res.writeHead(302, { Location: `http://127.0.0.1:${gateway.address().port}/api/fs/redirect-target` });
      return res.end();
    }
    if (url.pathname === '/api/fs/redirect-target') {
      seen.proxy.push({ path: '/api/fs/redirect-target' });
      return send(200, { reachedRedirectTarget: true });
    }

    return send(404, { error: 'not_found' });
  });

  gateway.on('upgrade', (req, socket) => {
    const reqUrl = new URL(req.url, 'http://127.0.0.1');
    const origin = req.headers.origin || '';
    const ticket = reqUrl.searchParams.get('ticket') || '';
    const expectedOrigin = `http://127.0.0.1:${gateway.address().port}`;
    seen.wsUpgrade.push({ origin, ticket, cookie: req.headers.cookie || '' });

    if (origin !== expectedOrigin || ticket !== 'TICKET-XYZ') {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.on('error', () => {});
    socket.on('end', () => socket.end());
    activeWsSockets.add(socket);
    socket.on('close', () => activeWsSockets.delete(socket));
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    socket.on('data', (chunk) => {
      if (chunk.length >= 2 && (chunk[0] & 0x0f) === 0x01) {
        const msg = Buffer.from('{"pong":true}', 'utf8');
        socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
      }
    });
  });

  const gwPort = await listenDynamic(gateway);
  const livePort = await freePort();
  const baseUrl = `http://127.0.0.1:${livePort}`;

  const stdout = [];
  const child = spawn(process.execPath, [SCRIPT], {
    cwd: ROOT,
    env: {
      ...process.env,
      FLUX_GATEWAY_URL: `http://127.0.0.1:${gwPort}`,
      FLUX_NO_OPEN_BROWSER: '1',
      PORT: String(livePort),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => stdout.push(String(d)));
  child.stderr.on('data', (d) => stdout.push(String(d)));

  t.after(async () => {
    child.kill();
    child.stdout.destroy();
    child.stderr.destroy();
    for (const sock of activeWsSockets) {
      sock.destroy();
    }
    gateway.closeAllConnections?.();
    await new Promise((resolve) => gateway.close(resolve));
  });

  await waitForServer(baseUrl, child);

  const postJson = async (pathname, payload) => {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { status: res.status, data: await res.json() };
  };

  await t.test('1. 输入框凭据被完整透传，链路换回真实 ticket', async () => {
    const { status, data } = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'alice',
      password: 'correct-horse',
    });
    assert.equal(status, 200);
    assert.equal(data.ok, true, '认证成功必须显式 ok:true');
    assert.equal(data.ticket, 'TICKET-XYZ', 'ticket 必须来自网关而非空字符串兜底');
    assert.equal(data.version, '0.23.2', 'version 必须透传自 /api/status');
    assert.equal(data.installId, 'inst-mock-uuid-1234', 'installId 必须透传自 /api/status');

    const login = seen.login.at(-1);
    assert.deepEqual(login.body, {
      username: 'alice',
      password: 'correct-horse',
      provider: 'basic',
    }, '严禁丢弃前端传入的 username/password 改用环境变量凭据');
    assert.equal(seen.ticket.at(-1).headers.cookie, 'session=sid-42',
      'ws-ticket 必须携带登录下发的 Cookie，否则网关返回 no_cookie');
  });

  await t.test('2. REST 降级代理透传 X-WS-Ticket 与会话 Cookie', async () => {
    const { data } = await postJson('/__gw/proxy', {
      baseUrl: `http://127.0.0.1:${gwPort}`,
      path: '/api/probe',
      method: 'GET',
      ticket: 'TICKET-XYZ',
    });
    assert.equal(data.reached, true);
    const probe = seen.proxy.at(-1);
    assert.equal(probe.headers['x-ws-ticket'], 'TICKET-XYZ', 'ticket 不得在代理层被丢弃');
    assert.equal(probe.headers.cookie, 'session=sid-42');
  });

  await t.test('3. 密码错误必须 ok:false，禁止伪装为成功空 ticket', async () => {
    const { data } = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'alice',
      password: 'wrong',
    });
    assert.equal(data.ok, false);
    assert.match(data.message, /401/);
    assert.equal('ticket' in data, false, '失败响应绝不能携带 ticket 字段');
  });

  await t.test('4. 登录成功但未下发 Cookie 必须显式失败', async () => {
    const { data } = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'no-cookie',
      password: 'correct-horse',
    });
    assert.equal(data.ok, false);
    assert.match(data.message, /Cookie/);
  });

  await t.test('5. ws-ticket 返回空 ticket 必须显式失败（Failure Is Not Empty）', async () => {
    const { data } = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'no-ticket',
      password: 'correct-horse',
    });
    assert.equal(data.ok, false);
    assert.match(data.message, /ticket/);
  });

  await t.test('6. 启动阶段不再发起空密码预登录', () => {
    assert.equal(
      stdout.join('').includes('网关登录警告'),
      false,
      '旧实现的 401 预登录警告必须消失',
    );
  });

  await t.test('7. /inject.js 暴露 proxyWebSocketUrl 将跨源地址重写为同源 /__gw/ws', async () => {
    const injectRes = await fetch(`${baseUrl}/inject.js`);
    assert.equal(injectRes.status, 200);
    const injectCode = await injectRes.text();
    assert.match(injectCode, /proxyWebSocketUrl\s*:/, '必须注入 proxyWebSocketUrl 宿主钩子');
    assert.match(injectCode, /\/__gw\/ws\?target=/, '必须映射到同源 /__gw/ws 隧道');
  });

  await t.test('8. /__gw/ws 同源隧道覆盖跨源 Origin 并支持双向 WebSocket 通信', async () => {
    const authRes = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'alice',
      password: 'correct-horse',
    });
    assert.equal(authRes.data.ok, true);
    const targetWsUrl = `ws://127.0.0.1:${gwPort}/api/ws?ticket=TICKET-XYZ`;
    const proxyUpgrade = (pathAndQuery, originHeader) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port: livePort,
            path: pathAndQuery,
            method: 'GET',
            headers: {
              Connection: 'Upgrade',
              Upgrade: 'websocket',
              'Sec-WebSocket-Version': '13',
              'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
              Origin: originHeader,
            },
          }
        );
        req.on('upgrade', (res, sock) => { sock.on('error', () => {}); resolve({ statusCode: res.statusCode, sock }); });
        req.on('response', (res) => {
          res.resume();
          resolve({ statusCode: res.statusCode, sock: null });
        });
        req.on('error', reject);
        req.end();
      });

    const directBlocked = await new Promise((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1',
        port: gwPort,
        path: '/api/ws?ticket=TICKET-XYZ',
        method: 'GET',
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
          Origin: baseUrl,
        },
      });
      req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
      req.on('upgrade', (_res, sock) => { sock.destroy(); resolve(101); });
      req.end();
    });
    assert.equal(directBlocked, 403, '不经隧道直接携带 9120 Origin 必须被假网关 403 拒绝');

    const proxied = await proxyUpgrade(`/__gw/ws?target=${encodeURIComponent(targetWsUrl)}`, baseUrl);
    assert.equal(proxied.statusCode, 101, '经 /__gw/ws 隧道必须完成 101 升级');
    const latestUpgrade = seen.wsUpgrade.at(-1);
    assert.equal(latestUpgrade.origin, `http://127.0.0.1:${gwPort}`, '隧道必须注入与网关同源的 Origin');
    assert.equal(latestUpgrade.cookie, 'session=sid-42', '隧道必须透传已登录会话 Cookie');

    const received = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS 隧道双向收发超时')), 3000);
      proxied.sock.on('data', (chunk) => {
        if (chunk.length >= 2 && (chunk[0] & 0x0f) === 0x01) {
          clearTimeout(timer);
          const len = chunk[1] & 0x7f;
          resolve(chunk.subarray(2, 2 + len).toString('utf8'));
        }
      });
      const payload = Buffer.from('{"ping":1}', 'utf8');
      const mask = crypto.randomBytes(4);
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
      proxied.sock.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]));
    });
    proxied.sock.destroy();
    assert.equal(received, '{"pong":true}', '隧道必须完整透传双向 WebSocket 帧');

    const badProto = await proxyUpgrade(`/__gw/ws?target=${encodeURIComponent(`http://127.0.0.1:${gwPort}/api/ws`)}`, baseUrl);
    assert.equal(badProto.statusCode, 400, '非法目标协议必须被隧道拒绝 (400)');

    const missingTarget = await proxyUpgrade('/__gw/ws', baseUrl);
    assert.equal(missingTarget.statusCode, 400, '缺失 target 参数必须被拒绝 (400)');

    const malformedTarget = await proxyUpgrade('/__gw/ws?target=not%3A%2F%2F%5B', baseUrl);
    assert.equal(malformedTarget.statusCode, 400, '畸形 target URL 必须被拒绝 (400)');

    const selfProxy = await proxyUpgrade(`/__gw/ws?target=${encodeURIComponent(`ws://127.0.0.1:${livePort}/__gw/ws`)}`, baseUrl);
    assert.equal(selfProxy.statusCode, 400, '递归指向 /__gw/ws 必须被拒绝 (400)');

    const evilOrigin = await proxyUpgrade(`/__gw/ws?target=${encodeURIComponent(targetWsUrl)}`, 'https://evil.example.com');
    assert.equal(evilOrigin.statusCode, 403, '外部非回环 Origin 请求本地代理必须被拒绝 (403)');

    const upstreamRejected = await proxyUpgrade(`/__gw/ws?target=${encodeURIComponent(`ws://127.0.0.1:${gwPort}/api/ws?ticket=EXPIRED`)}`, baseUrl);
    assert.equal(upstreamRejected.statusCode, 403, '上游网关拒绝升级时必须透传 403 状态码');

    const unreachablePort = await freePort();
    const upstreamDown = await proxyUpgrade(`/__gw/ws?target=${encodeURIComponent(`ws://127.0.0.1:${unreachablePort}/api/ws`)}`, baseUrl);
    assert.equal(upstreamDown.statusCode, 502, '上游不可达时必须返回 502');

    const badPath = await proxyUpgrade('/__gw/unknown', baseUrl);
    assert.equal(badPath.statusCode, 404, '非 /__gw/ws 路径升级必须拒绝 (404)');

    const closingConn = await proxyUpgrade(`/__gw/ws?target=${encodeURIComponent(targetWsUrl)}`, baseUrl);
    assert.equal(closingConn.statusCode, 101);
    const serverSideSock = [...activeWsSockets].at(-1);
    const closedOnGateway = new Promise((resolve) => {
      serverSideSock.once('close', () => resolve(true));
      setTimeout(() => resolve(false), 2000);
    });
    closingConn.sock.destroy();
    assert.equal(await closedOnGateway, true, '客户端断开后代理必须同步销毁上游连接防止孤儿句柄泄漏');

    const loginCountBeforeReuse = seen.login.length;
    const ticketCountBeforeReuse = seen.ticket.length;
    const reusedAuth = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'alice',
      password: 'correct-horse',
    });
    assert.equal(reusedAuth.data.ok, true);
    assert.equal(reusedAuth.data.ticket, 'TICKET-XYZ');
    assert.equal(seen.login.length, loginCountBeforeReuse, '同凭据重复 /__gw/auth 必须复用既有 Cookie，不得重复触发 /auth/password-login');
    assert.equal(seen.ticket.length, ticketCountBeforeReuse + 1, '复用 Cookie 时仍须向 /api/auth/ws-ticket 换取最新 ticket');

    const wrongAfterReuse = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'alice',
      password: 'wrong-password-changed',
    });
    assert.equal(wrongAfterReuse.data.ok, false, '密码变更后绝不能复用旧 Cookie');
    assert.equal(seen.login.length, loginCountBeforeReuse + 1, '密码变更必须重新打到 /auth/password-login 进行校验');
  });

  await t.test('5. 本地工作区文件树列举与文件预览安全边界 (/__fs/list-directory & /__fs/read-file)', async () => {
    const dirRes = await postJson('/__fs/list-directory', {});
    assert.equal(dirRes.status, 200);
    assert.ok(Array.isArray(dirRes.data));
    assert.ok(dirRes.data.some((e) => e.name === 'package.json' && e.isDirectory === false));
    assert.ok(dirRes.data.some((e) => e.name === 'packages' && e.isDirectory === true));
    assert.equal(dirRes.data.some((e) => e.name === '.git' || e.name === '.env'), false);

    const escapeDir = await postJson('/__fs/list-directory', { dirPath: '../../../outside' });
    assert.equal(escapeDir.data, null);

    const evilDir = await fetch(`${baseUrl}/__fs/list-directory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: '{}',
    });
    assert.equal(evilDir.status, 403);

    const fileRes = await postJson('/__fs/read-file', { filePath: 'package.json' });
    assert.equal(fileRes.status, 200);
    assert.ok(typeof fileRes.data?.content === 'string' && fileRes.data.content.includes('hermes-flux-monorepo'));

    const envFile = await postJson('/__fs/read-file', { filePath: '.env' });
    assert.equal(envFile.data?.content, null);

    const escapeFile = await postJson('/__fs/read-file', { filePath: '../outside.txt' });
    assert.equal(escapeFile.data?.content, null);
  });

  await t.test('6. 本地与远程流式附件下载 (/__fs/download & /__gw/download) 二进制字节无损校验', async () => {
    // 1. 先让 fake gateway 开放一个带 MZ/.exe 任意二进制字节的 /api/files/download（模拟 /api/fs/download 404 回退）
    const binaryPayload = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0xff, 0xfe, 0x00, 0x45, 0x4c, 0x46]);
    const binGwSeenHeaders = [];
    const binGw = http.createServer((req, res) => {
      binGwSeenHeaders.push({ url: req.url, cookie: req.headers.cookie });
      const reqUrl = new URL(req.url, 'http://127.0.0.1');
      if (reqUrl.pathname === '/api/files/download') {
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(binaryPayload.length),
          'Content-Disposition': 'attachment; filename="agent-tool.exe"',
        });
        res.end(binaryPayload);
        return;
      }
      if (reqUrl.pathname === '/api/spa-fake.png') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body>SPA</body></html>');
        return;
      }
      if (reqUrl.pathname.endsWith('/api/status')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ auth_required: !reqUrl.pathname.includes('noauth') }));
        return;
      }
      if (reqUrl.pathname === '/api/auth/ws-ticket') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'no_cookie' }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    const binGwPort = await listenDynamic(binGw);
    t.after(async () => {
      binGw.closeAllConnections?.();
      await new Promise((resolve) => binGw.close(resolve));
    });

    // 本地工作区流式下载 HEAD + GET
    const localHead = await fetch(`${baseUrl}/__fs/download?path=package.json`, { method: 'HEAD' });
    assert.equal(localHead.status, 200);
    assert.match(localHead.headers.get('content-disposition') || '', /attachment/);

    const localGet = await fetch(`${baseUrl}/__fs/download?path=package.json`);
    assert.equal(localGet.status, 200);
    assert.ok((await localGet.text()).includes('hermes-flux-monorepo'));

    const envDl = await fetch(`${baseUrl}/__fs/download?path=.env`);
    assert.equal(envDl.status, 404);

    // 先重新认证到主 gwPort（写入 sessionCookie & authenticatedOrigin），再验证跨 Origin 访问 binGwPort 绝不泄露 Cookie
    const reAuth = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'alice',
      password: 'correct-horse',
    });
    assert.equal(reAuth.data.ok, true);

    // 远程网关二进制流式下载（包含 404 从 /api/fs/download 回退 /api/files/download，且不跨 Origin 带 Cookie）
    const gwBinRes = await fetch(
      `${baseUrl}/__gw/download?path=${encodeURIComponent('/opt/data/workspace/agent-tool.exe')}&baseUrl=${encodeURIComponent(`http://127.0.0.1:${binGwPort}`)}`,
    );
    assert.equal(gwBinRes.status, 200);
    assert.match(gwBinRes.headers.get('content-disposition') || '', /agent-tool\.exe/);
    const downloadedBuf = Buffer.from(await gwBinRes.arrayBuffer());
    assert.deepEqual(downloadedBuf, binaryPayload, '二进制下载必须逐字节无损还原（含 NUL 与 high-bit 字节）');
    assert.ok(binGwSeenHeaders.every((h) => !h.cookie), '不同 Origin 上游下载绝不得携带主网关 sessionCookie');

    // /__gw/proxy 遇到返回 text/html 的 .png URL 不得误转为 data:image base64，且同样隔离 Cookie
    const htmlImgProxy = await postJson('/__gw/proxy', {
      baseUrl: `http://127.0.0.1:${binGwPort}`,
      path: '/api/spa-fake.png',
      method: 'GET',
    });
    assert.equal(htmlImgProxy.data, '<html><body>SPA</body></html>');
    assert.equal(binGwSeenHeaders.at(-1).cookie, undefined);

    // 静态资源伺服：.env* 与路径越界必须统一返回 404
    const staticEnv = await fetch(`${baseUrl}/.env`);
    assert.equal(staticEnv.status, 404);
    const staticNestedEnv = await fetch(`${baseUrl}/packages/.env.local`);
    assert.equal(staticNestedEnv.status, 404);
    const staticEscape = await fetch(`${baseUrl}/../../../outside.txt`);
    assert.equal(staticEscape.status, 404);

    // 校验 /inject.js 暴露 saveFile 与强异常化 httpProxy，且 sourcePath 优先并禁止空内容 0 字节兜底
    const injectCode = await (await fetch(`${baseUrl}/inject.js`)).text();
    assert.match(injectCode, /saveFile\s*:/);
    assert.match(injectCode, /\/__gw\/download\?/);
    assert.match(injectCode, /if\s*\(sourcePath\)\s*\{/);
    assert.match(injectCode, /!remoteUrl\s*&&\s*!content/);
    assert.match(injectCode, /if\s*\(!r\.ok\)/);
    assert.match(injectCode, /relayRequestOtp\s*:/);
    assert.match(injectCode, /relayVerifyOtp\s*:/);
    assert.match(injectCode, /relayCreatePreAuthKey\s*:/);
    assert.match(injectCode, /relayRenameInstance\s*:/);
    assert.match(injectCode, /relayUnbindInstance\s*:/);
    assert.match(injectCode, /relayRevokeDevice\s*:/);

    // 重连跨 Origin（空密码）绝不得将主网关 Cookie 发送到 binGwPort 的 /api/auth/ws-ticket，且须要求输入凭据
    const crossReconnect = await postJson('/__gw/auth', { url: `http://127.0.0.1:${binGwPort}` });
    assert.equal(crossReconnect.data.ok, false);
    assert.match(crossReconnect.data.message, /用户名与密码/);
    assert.ok(binGwSeenHeaders.every((h) => !h.cookie), '空密码跨 Origin 重连 ws-ticket 不得携带主网关 Cookie');

    // 主网关失败登录 (401) 不得清空既有的有效 sessionCookie（避免刷新或误输密码破坏已登录会话）
    const fail401 = await postJson('/__gw/auth', {
      url: `http://127.0.0.1:${gwPort}`,
      username: 'alice',
      password: 'wrong-password',
    });
    assert.equal(fail401.data.ok, false);
    await postJson('/__gw/proxy', { baseUrl: `http://127.0.0.1:${gwPort}`, path: '/api/probe', method: 'GET' });
    assert.equal(seen.proxy.at(-1).headers.cookie, 'session=sid-42', '登录 401 不得清空既有有效 sessionCookie');

    // 重新登录 gwPort 后再连接免密 binGwPort：双网关 Cookie 按 Origin 隔离（gwPort 保留、binGwPort 绝不带 Cookie）；同源切换免密则清理自身 Cookie
    await postJson('/__gw/auth', { url: `http://127.0.0.1:${gwPort}`, username: 'alice', password: 'correct-horse' });
    const noAuthSwitch = await postJson('/__gw/auth', { url: `http://127.0.0.1:${binGwPort}/noauth` });
    assert.equal(noAuthSwitch.data.ok, true);
    await postJson('/__gw/proxy', { baseUrl: `http://127.0.0.1:${gwPort}`, path: '/api/probe', method: 'GET' });
    assert.equal(seen.proxy.at(-1).headers.cookie, 'session=sid-42', '连接免密副网关不得清除主网关已登录 Cookie');
    await postJson('/__gw/proxy', { baseUrl: `http://127.0.0.1:${binGwPort}`, path: '/api/spa-fake.png', method: 'GET' });
    assert.equal(binGwSeenHeaders.at(-1).cookie, undefined, '免密副网关绝不得接收主网关 Cookie');
    const sameOriginNoAuth = await postJson('/__gw/auth', { url: `http://127.0.0.1:${gwPort}/noauth` });
    assert.equal(sameOriginNoAuth.data.ok, true);
    await postJson('/__gw/proxy', { baseUrl: `http://127.0.0.1:${gwPort}`, path: '/api/probe', method: 'GET' });
    assert.equal(seen.proxy.at(-1).headers.cookie, undefined, '同源切换免密网关时必须清理该 Origin 的旧 sessionCookie');
  });

  await t.test('7. ws-proxy.mjs getAllowedCookieOrigin 严格闭环策略（空值/不匹配 fail-closed，大小写匹配与未传守卫放行）', async () => {
    const wsCookiesSeen = [];
    const upstreamSrv = http.createServer();
    upstreamSrv.on('upgrade', (req, socket) => {
      wsCookiesSeen.push(req.headers.cookie || '');
      const key = req.headers['sec-websocket-key'];
      const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.end();
    });
    const upstreamPort = await listenDynamic(upstreamSrv);
    t.after(async () => {
      upstreamSrv.closeAllConnections?.();
      await new Promise((r) => upstreamSrv.close(r));
    });

    let allowedOrigin = '';
    const proxySrv = http.createServer();
    attachGatewayWsProxy(proxySrv, () => 'session=ws-secret', () => allowedOrigin);
    const proxyPort = await listenDynamic(proxySrv);
    t.after(async () => {
      proxySrv.closeAllConnections?.();
      await new Promise((r) => proxySrv.close(r));
    });

    const openWsOnce = (port) =>
      new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: `/__gw/ws?target=${encodeURIComponent(`ws://127.0.0.1:${upstreamPort}/api/ws`)}`,
          headers: {
            Origin: `http://127.0.0.1:${port}`,
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
          },
        });
        req.on('upgrade', (_res, sock) => {
          sock.destroy();
          resolve();
        });
        req.on('error', reject);
        req.end();
      });

    // 空 allowedOrigin 必须 fail-closed 拒绝携带 Cookie
    allowedOrigin = '';
    await openWsOnce(proxyPort);
    assert.equal(wsCookiesSeen.at(-1), '');

    // 不匹配 Origin 同样 fail-closed
    allowedOrigin = 'http://127.0.0.1:1';
    await openWsOnce(proxyPort);
    assert.equal(wsCookiesSeen.at(-1), '');

    // 大小写不一致但同 Origin 允许发送 Cookie
    allowedOrigin = `HTTP://127.0.0.1:${upstreamPort}`;
    await openWsOnce(proxyPort);
    assert.equal(wsCookiesSeen.at(-1), 'session=ws-secret');

    // 未传入 getAllowedCookieOrigin 时保持向后兼容允许发送 Cookie
    const openProxySrv = http.createServer();
    attachGatewayWsProxy(openProxySrv, () => 'session=legacy');
    const openProxyPort = await listenDynamic(openProxySrv);
    t.after(async () => {
      openProxySrv.closeAllConnections?.();
      await new Promise((r) => openProxySrv.close(r));
    });
    await openWsOnce(openProxyPort);
    assert.equal(wsCookiesSeen.at(-1), 'session=legacy');
  });

  await t.test('8. /__preview/* 富文档预览会话注册/CORS/Origin:null/.env拦截/吊销 与 扩展媒体代理', async () => {
    const gwOrigin = `http://127.0.0.1:${gwPort}`;
    // 重新以 alice 认证建立 cookie 以验证同源预览代理
    const authRes = await postJson('/__gw/auth', {
      url: gwOrigin,
      username: 'alice',
      password: 'correct-horse',
    });
    assert.equal(authRes.data.ok, true);

    const reg = await postJson('/__preview/register', {
      entryPath: 'docs/report.html',
      entryContent: '<html><link rel="stylesheet" href="./app.css"></html>',
      gatewayUrl: gwOrigin,
    });
    assert.equal(reg.status, 200);
    assert.ok(reg.data.token && String(reg.data.entryUrl).startsWith(`/__preview/${reg.data.token}/`));

    const entryRes = await fetch(`${baseUrl}${reg.data.entryUrl}`);
    assert.equal(entryRes.status, 200);
    assert.equal(await entryRes.text(), '<html><link rel="stylesheet" href="./app.css"></html>');

    const cssUrl = new URL('./app.css', `${baseUrl}${reg.data.entryUrl}`).href;
    const cssRes = await fetch(cssUrl, {
      headers: { Origin: 'null' },
    });
    assert.equal(cssRes.status, 200);
    assert.equal(cssRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(await cssRes.text(), 'body{margin:0}');

    const evilOriginRes = await fetch(cssUrl, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilOriginRes.status, 403);

    // 无工作区映射时，脱离 /__rel__/ 尝试根相对逃逸必须返 403
    const escapeModeBRes = await fetch(`${baseUrl}/__preview/${reg.data.token}/docs/app.css`);
    assert.equal(escapeModeBRes.status, 403);

    const envRes = await fetch(`${baseUrl}/__preview/${reg.data.token}/.env`);
    assert.equal(envRes.status, 403);

    const injectRes = await fetch(`${baseUrl}/inject.js`);
    const injectCode = await injectRes.text();
    assert.ok(injectCode.includes('registerPreviewSession'));
    assert.ok(injectCode.includes('revokePreviewSession'));

    const revokeRes = await postJson('/__preview/revoke', { token: reg.data.token });
    assert.equal(revokeRes.status, 200);
    const afterRevoke = await fetch(`${baseUrl}${reg.data.entryUrl}`);
    assert.equal(afterRevoke.status, 404);

    // proxy 与 /__fs/read-file 支持音频与字体转精确 MIME Data URL
    const audioProxy = await postJson('/__gw/proxy', {
      baseUrl: gwOrigin,
      path: '/api/fs/download?path=voice.mp3',
      method: 'GET',
    });
    assert.ok(String(audioProxy.data).startsWith('data:audio/mpeg;base64,'));

    const fontProxy = await postJson('/__gw/proxy', {
      baseUrl: gwOrigin,
      path: '/api/fs/download?path=ui.woff2',
      method: 'GET',
    });
    assert.ok(String(fontProxy.data).startsWith('data:font/woff2;base64,'));

    const rendererDistDir = path.join(ROOT, 'packages', 'desktop', 'dist', 'renderer');
    const sampleFontRel = fs.readdirSync(rendererDistDir, { recursive: true }).find((p) => String(p).endsWith('.woff2'));
    assert.ok(sampleFontRel, 'dist/renderer 应包含 .woff2 字体用于 /__fs/read-file 测试');
    const localFontRes = await postJson('/__fs/read-file', {
      filePath: path.join(rendererDistDir, String(sampleFontRel)),
    });
    assert.ok(String(localFontRes.data?.content).startsWith('data:font/woff2;base64,'));
  });

  await t.test('9. /__secret/* 与 /__gw/clear-cookie 安全边界、刷新复用 Cookie 及 ticket 401 清理', async () => {
    const html = await (await fetch(`${baseUrl}/`)).text();
    const tokenMatch = html.match(/<meta\s+name="flux-secret-token"\s+content="([0-9a-f]+)"/i);
    assert.ok(tokenMatch && tokenMatch[1], 'index.html 必须注入启动期随机 CSRF token');
    const csrfToken = tokenMatch[1];

    const injectRes = await fetch(`${baseUrl}/inject.js`);
    assert.equal(injectRes.status, 200);
    const injectCode = await injectRes.text();
    assert.equal(injectCode.includes(csrfToken), false, '/inject.js 严禁内联 CSRF token（防 XSSI）');
    assert.match(injectCode, /setGatewaySecret\s*:/);
    assert.match(injectCode, /getGatewaySecret\s*:/);
    assert.match(injectCode, /deleteGatewaySecret\s*:/);
    assert.match(injectCode, /clearGatewayCookie\s*:/);

    const injectCrossSite = await fetch(`${baseUrl}/inject.js`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(injectCrossSite.status, 403);

    // /__gw/auth 与 /__gw/proxy 拒绝跨源/跨端口/cross-site 请求
    const evilAuth = await fetch(`${baseUrl}/__gw/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3000' },
      body: JSON.stringify({ url: `http://127.0.0.1:${gwPort}` }),
    });
    assert.equal(evilAuth.status, 403);
    const evilProxy = await fetch(`${baseUrl}/__gw/proxy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ baseUrl: `http://127.0.0.1:${gwPort}`, path: '/api/probe' }),
    });
    assert.equal(evilProxy.status, 403);

    // /__secret/* 校验矩阵：无 Origin / 错端口 Origin / cross-site / 错 CSRF Token 均 403
    const secNoOrigin = await fetch(`${baseUrl}/__secret/set`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Flux-Secret-Token': csrfToken },
      body: JSON.stringify({ key: 'k', value: 'v' }),
    });
    assert.equal(secNoOrigin.status, 403);

    const secWrongPort = await fetch(`${baseUrl}/__secret/set`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://127.0.0.1:3000',
        'X-Flux-Secret-Token': csrfToken,
      },
      body: JSON.stringify({ key: 'k', value: 'v' }),
    });
    assert.equal(secWrongPort.status, 403);

    const secCrossSite = await fetch(`${baseUrl}/__secret/set`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        'Sec-Fetch-Site': 'cross-site',
        'X-Flux-Secret-Token': csrfToken,
      },
      body: JSON.stringify({ key: 'k', value: 'v' }),
    });
    assert.equal(secCrossSite.status, 403);

    const secBadToken = await fetch(`${baseUrl}/__secret/set`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        'Sec-Fetch-Site': 'same-origin',
        'X-Flux-Secret-Token': 'wrong-token',
      },
      body: JSON.stringify({ key: 'k', value: 'v' }),
    });
    assert.equal(secBadToken.status, 403);

    // 合法同源 + CSRF token 完成 set / get / delete 闭环
    const secretPost = (pathname, payload) =>
      fetch(`${baseUrl}${pathname}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          'Sec-Fetch-Site': 'same-origin',
          'X-Flux-Secret-Token': csrfToken,
        },
        body: JSON.stringify(payload),
      }).then(async (r) => ({ status: r.status, data: await r.json() }));

    assert.deepEqual(await secretPost('/__secret/set', { key: 'gw-id:gw2', value: 'pw-2' }), {
      status: 200,
      data: { ok: true },
    });
    assert.deepEqual(await secretPost('/__secret/has', { key: 'gw-id:gw2' }), {
      status: 200,
      data: { has: true },
    });
    assert.deepEqual(await secretPost('/__secret/list', {}), {
      status: 200,
      data: { keys: ['gw-id:gw2'] },
    });
    assert.deepEqual(await secretPost('/__secret/get', { key: 'gw-id:gw2' }), {
      status: 200,
      data: { value: 'pw-2' },
    });
    assert.deepEqual(await secretPost('/__secret/delete', { key: 'gw-id:gw2' }), {
      status: 200,
      data: { ok: true },
    });
    assert.deepEqual(await secretPost('/__secret/has', { key: 'gw-id:gw2' }), {
      status: 200,
      data: { has: false },
    });
    assert.deepEqual(await secretPost('/__secret/get', { key: 'gw-id:gw2' }), {
      status: 200,
      data: { value: null },
    });

    // 刷新场景：已持久化 username='alice' 但 password='' 时，复用有效 Cookie 换回 ticket，不向 login 发空密码
    const gwOrigin = `http://127.0.0.1:${gwPort}`;
    const loginRes = await postJson('/__gw/auth', {
      url: gwOrigin,
      username: 'alice',
      password: 'correct-horse',
    });
    assert.equal(loginRes.data.ok, true);
    const loginCountBeforeRefresh = seen.login.length;
    const refreshRes = await postJson('/__gw/auth', {
      url: gwOrigin,
      username: 'alice',
      password: '',
    });
    assert.equal(refreshRes.data.ok, true);
    assert.equal(refreshRes.data.ticket, 'TICKET-XYZ');
    assert.equal(seen.login.length, loginCountBeforeRefresh, '刷新复用有效 cookie 时不得再发空密码登录');

    // /__gw/clear-cookie 清理指定 origin Cookie，且拒绝未授权请求
    const evilClear = await fetch(`${baseUrl}/__gw/clear-cookie`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: baseUrl },
      body: JSON.stringify({ url: gwOrigin }),
    });
    assert.equal(evilClear.status, 403);
    const okClear = await secretPost('/__gw/clear-cookie', { url: gwOrigin });
    assert.deepEqual(okClear, { status: 200, data: { ok: true } });
    await postJson('/__gw/proxy', { baseUrl: gwOrigin, path: '/api/probe', method: 'GET' });
    assert.equal(seen.proxy.at(-1).headers.cookie, undefined);

    // ws-ticket 返回 401 时必须清空失效 cookie
    const ticket401Res = await postJson('/__gw/auth', {
      url: gwOrigin,
      username: 'ticket-401',
      password: 'correct-horse',
    });
    assert.equal(ticket401Res.data.ok, false);
    assert.match(ticket401Res.data.message, /401/);
    await postJson('/__gw/proxy', { baseUrl: gwOrigin, path: '/api/probe', method: 'GET' });
    assert.equal(seen.proxy.at(-1).headers.cookie, undefined, 'ws-ticket 401 后必须清除失效 cookie');
  });

  await t.test('10. TC-SW-P1-01 (Bug #11): /__relay/* Token 校验与 /__gw/download-batch Origin/Token/3xx 重定向阻断', async () => {
    const html = await (await fetch(`${baseUrl}/`)).text();
    const tokenMatch = html.match(/<meta\s+name="flux-secret-token"\s+content="([0-9a-f]+)"/i);
    assert.ok(tokenMatch && tokenMatch[1], 'index.html 必须注入 CSRF token');
    const csrfToken = tokenMatch[1];

    // 1. /__relay/* 缺失或错误 X-Flux-Secret-Token 必须返回 403
    assert.equal((await fetch(`${baseUrl}/__relay/status`)).status, 403);
    assert.equal(
      (await fetch(`${baseUrl}/__relay/status`, { headers: { 'X-Flux-Secret-Token': 'bad-tok' } })).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/__relay/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
          body: '{}',
        })
      ).status,
      403,
    );
    const okRelayStatus = await fetch(`${baseUrl}/__relay/status`, {
      headers: { 'X-Flux-Secret-Token': csrfToken, 'Sec-Fetch-Site': 'same-origin' },
    });
    assert.equal(okRelayStatus.status, 200);

    // 2. /__gw/download-batch 拒绝跨源 Origin 或缺失 CSRF Token，并拦截 302 重定向
    assert.equal(
      (
        await fetch(`${baseUrl}/__gw/download-batch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: 'http://127.0.0.1:3000',
            'X-Flux-Secret-Token': csrfToken,
          },
          body: JSON.stringify({ items: [{ fileName: 'x.txt', content: 'hi' }] }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/__gw/download-batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'Sec-Fetch-Site': 'same-origin' },
          body: JSON.stringify({ items: [{ fileName: 'x.txt', content: 'hi' }] }),
        })
      ).status,
      403,
    );

    const proxyLenBefore = seen.proxy.length;
    const redirRes = await fetch(`${baseUrl}/__gw/download-batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        'Sec-Fetch-Site': 'same-origin',
        'X-Flux-Secret-Token': csrfToken,
      },
      body: JSON.stringify({
        items: [{ fileName: 'trap.txt', remoteUrl: `http://127.0.0.1:${gwPort}/api/fs/redirect-trap` }],
      }),
    });
    assert.notEqual(redirRes.status, 200);
    assert.equal(
      seen.proxy.slice(proxyLenBefore).some((p) => p.path === '/api/fs/redirect-target'),
      false,
      'download-batch 禁止跟随 HTTP 3xx 重定向',
    );
  });

  await t.test('11. TC-SW-P2-02: /__gw/download forwards Range header and preserves 206 Content-Range', async () => {
    const payload = Buffer.from('0123456789ABCDEF');
    const mediaSrv = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/api/fs/download') {
        const range = String(req.headers.range || '');
        const m = /^bytes=(\d+)-(\d+)$/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = Number(m[2]);
          const slice = payload.subarray(start, end + 1);
          res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Content-Length': String(slice.length),
            'Content-Range': `bytes ${start}-${end}/${payload.length}`,
            'Accept-Ranges': 'bytes',
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    const mediaPort = await new Promise((resolve) => mediaSrv.listen(0, '127.0.0.1', () => resolve(mediaSrv.address().port)));
    try {
      const mediaOrigin = `http://127.0.0.1:${mediaPort}`;
      const r = await fetch(`${baseUrl}/__gw/download?path=demo.mp4&baseUrl=${encodeURIComponent(mediaOrigin)}`, {
        headers: { Range: 'bytes=4-9' },
      });
      assert.equal(r.status, 206);
      assert.equal(r.headers.get('content-range'), `bytes 4-9/${payload.length}`);
      assert.equal(r.headers.get('accept-ranges'), 'bytes');
      assert.equal(await r.text(), '456789');
    } finally {
      await new Promise((r) => mediaSrv.close(r));
    }
  });
});

test('createRelayBrowserBridge handles /__relay/* HTTP routes and custom WS upgrade over attachGatewayWsProxy', async () => {
  const sent = [];
  let closedId = null;
  let openCb = null;
  const fakeRelay = createRelayBrowserBridge({
    secretStore: new Map(),
    serviceOverride: {
      relayBridge: {
        manager: { getClient: (id) => (id === 'inst_ok' ? { isConnected: () => true } : undefined) },
        fetchImpl: async (u) => new Response(JSON.stringify({ proxied: String(u) }), { status: 200 }),
      },
      svc: {
        getStatus: async () => ({ loggedIn: false, instances: [] }),
        login: async (b) => ({ ok: true, email: b.email }),
        requestOtp: async (b) => ({ ok: true, email: b.email, expiresInSec: 300 }),
        verifyOtp: async (b) => ({ ok: true, email: b.email, code: b.code }),
        createPreAuthKey: async (b) => ({ ok: true, preAuthKey: 'pak_1', ttlSec: b?.ttlSec ?? 600 }),
        renameInstance: async (b) => ({ ok: true, instanceId: b.instanceId, displayName: b.displayName }),
        updateInstanceRoutes: async (b) => ({
          ok: true,
          instanceId: b.instanceId,
          endpoints: b.endpoints,
          routePolicy: b.routePolicy,
        }),
        upsertDirectInstance: async (b) => ({
          ok: true,
          instanceId: 'inst_direct_1',
          installId: b.installId,
        }),
        unbindInstance: async (b) => ({ ok: true, unbound: b.instanceId }),
        revokeDevice: async (b) => ({ ok: true, revoked: b.deviceId }),
        logout: async () => ({ ok: true }),
        refreshInstances: async () => ({ ok: true }),
        connectInstance: async (b) =>
          b.instanceId === 'inst_fail'
            ? { ok: false, error: 'offline' }
            : { ok: true, instanceId: b.instanceId },
        disconnectInstance: (id) => id === 'inst_ok',
        openRpcSocket: (_url, emit) => {
          openCb = emit;
          setTimeout(() => emit({ socketId: 1, kind: 'open' }), 10);
          return 1;
        },
        sendRpcSocket: (_id, d) => {
          sent.push(d);
          openCb?.({ socketId: 1, kind: 'message', data: `echo:${d}` });
          return true;
        },
        closeRpcSocket: (id) => {
          closedId = id;
        },
        disposeAll: () => {},
      },
    },
  });

  // HTTP routes & tunnel check
  const results = [];
  const sendJson = (obj) => results.push(obj);
  assert.equal(await fakeRelay.handleHttpRoute('/other', {}, sendJson), false);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/status', {}, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/login', { email: 'a@b' }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/otp-request', { email: 'a@b' }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/otp-verify', { email: 'a@b', code: '123456' }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/pre-auth-key', { ttlSec: 300 }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/rename-instance', { instanceId: 'inst_ok', displayName: 'Box' }, sendJson), true);
  assert.equal(
    await fakeRelay.handleHttpRoute(
      '/__relay/update-instance-routes',
      { instanceId: 'inst_ok', endpoints: [{ kind: 'public', url: 'https://fn.example:1519' }], routePolicy: 'auto' },
      sendJson,
    ),
    true,
  );
  assert.equal(
    await fakeRelay.handleHttpRoute(
      '/__relay/upsert-direct-instance',
      { installId: 'inst-mock-uuid-1234', endpoints: [{ kind: 'public', url: 'https://fn.example:1519' }], routePolicy: 'auto' },
      sendJson,
    ),
    true,
  );
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/unbind-instance', { instanceId: 'inst_ok' }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/revoke-device', { deviceId: 'dev_1' }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/refresh', {}, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/connect', { instanceId: 'inst_ok' }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/disconnect', { instanceId: 'inst_ok' }, sendJson), true);
  assert.equal(await fakeRelay.handleHttpRoute('/__relay/logout', {}, sendJson), true);
  assert.equal(results.length, 14);
  assert.deepEqual(results[2], { ok: true, email: 'a@b', expiresInSec: 300 });
  assert.deepEqual(results[3], { ok: true, email: 'a@b', code: '123456' });
  assert.deepEqual(results[4], { ok: true, preAuthKey: 'pak_1', ttlSec: 300 });
  assert.deepEqual(results[5], { ok: true, instanceId: 'inst_ok', displayName: 'Box' });
  assert.deepEqual(results[6], {
    ok: true,
    instanceId: 'inst_ok',
    endpoints: [{ kind: 'public', url: 'https://fn.example:1519' }],
    routePolicy: 'auto',
  });
  assert.deepEqual(results[7], {
    ok: true,
    instanceId: 'inst_direct_1',
    installId: 'inst-mock-uuid-1234',
  });
  assert.deepEqual(results[8], { ok: true, unbound: 'inst_ok' });
  assert.deepEqual(results[9], { ok: true, revoked: 'dev_1' });

  await fakeRelay.ensureRelayTunnelForUrl('https://inst_ok.relay.hermes.internal');
  await assert.rejects(() => fakeRelay.ensureRelayTunnelForUrl('https://inst_fail.relay.hermes.internal'));
  const relRes = await fakeRelay.fetchImpl('https://inst_ok.relay.hermes.internal/api/status');
  assert.equal(relRes.status, 200);

  // WS upgrade through attachGatewayWsProxy
  const srv = http.createServer((_req, res) => {
    res.writeHead(200);
    res.end('ok');
  });
  attachGatewayWsProxy(
    srv,
    () => '',
    undefined,
    (req, sock, target) => fakeRelay.handleWsUpgrade(req, sock, target),
  );
  const port = await listenDynamic(srv);
  try {
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}/__gw/ws?target=${encodeURIComponent('wss://inst_ok.relay.hermes.internal/api/ws')}`,
    );
    const echo = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws echo timeout')), 5000);
      ws.addEventListener('open', () => ws.send('hello-relay'));
      ws.addEventListener('message', (ev) => {
        clearTimeout(t);
        resolve(String(ev.data));
      });
      ws.addEventListener('error', () => {
        clearTimeout(t);
        reject(new Error('ws error'));
      });
    });
    assert.equal(echo, 'echo:hello-relay');
    assert.deepEqual(sent, ['hello-relay']);
    ws.close();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(closedId, 1);
    await fakeRelay.disposeAll();
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test('createRelayBrowserBridge blocks post-4003 DEVICE_REVOKED and post-4009 SESSION_DISPLACED reconnects with zero rotation until explicit reauth', async () => {
  const { createDesktopRelayAccountService } = await import('../../packages/desktop/dist/main/relayAccountService.mjs');
  const { createRelayAccountClient } = await import('@hermes-flux/core');
  const gwPubKeyHex = '55'.repeat(32);
  const storeMap = new Map();
  const secretStore = {
    async setSecret(k, v) { storeMap.set(k, v); return true; },
    async getSecret(k) { return storeMap.get(k) ?? null; },
    async getSecretWithStatus(k) { return storeMap.has(k) ? { status: 'ok', value: storeMap.get(k) } : { status: 'missing' }; },
    getFailedDecryptKeys() { return []; },
    async deleteSecret(k) { return storeMap.delete(k); },
    async hasSecret(k) { return storeMap.has(k); },
    async listSecretKeys() { return Array.from(storeMap.keys()); },
  };

  let revoked = false;
  let displaced = false;
  let activeClients = 0;
  let regCfg = null;
  let clientObj = null;
  const authCalls = [];
  const assignCalls = [];

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/login')) {
        return new Response(JSON.stringify({
          ok: true,
          user: { userId: 'u_br', email: 'br@test.com', displayName: 'BR', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          sessionToken: 'tok_br',
          expiresAtMs: Date.now() + 60_000,
        }), { status: 200 });
      }
      if (u.endsWith('/v1/me')) {
        const stored = JSON.parse(storeMap.get('relay:client-identity:v2:u_br') || 'null');
        const devs = stored ? [{
          deviceId: stored.deviceId,
          userId: 'u_br',
          instanceId: 'inst_br',
          clientPubKeyHex: stored.pubKeyHex,
          label: 'Web',
          revokedAtMs: revoked && stored.deviceId === authCalls[0] ? 5555 : null,
          revocationEpoch: revoked ? 1 : 0,
        }] : [];
        return new Response(JSON.stringify({
          ok: true,
          user: { userId: 'u_br', email: 'br@test.com', displayName: 'BR', policyId: 'pro', disabled: false, hasPassword: true, createdAtMs: 1 },
          quotaPolicy: {},
          instances: [{
            instanceId: 'inst_br',
            hostname: 'gw-br',
            gwPubKeyHex,
            keyEpoch: 1,
            activePopId: 'pop-1',
            standbyPopId: null,
            activePopRegion: 'us',
            activePopHealthy: true,
            hasRelay: true,
            devices: devs,
          }],
          devices: devs,
        }), { status: 200 });
      }
      if (u.includes('/devices')) {
        const b = JSON.parse(String(init?.body || '{}'));
        authCalls.push(b.device_id);
        return new Response(JSON.stringify({ ok: true, device: { deviceId: b.device_id } }), { status: 200 });
      }
      if (u.endsWith('/v1/scheduler/assign')) {
        const b = JSON.parse(String(init?.body || '{}'));
        assignCalls.push(b.device_id);
        return new Response(JSON.stringify({
          primaryPop: { popId: 'pop-1', wsUrl: 'wss://pop1.example/ws', regionId: 'us' },
          standbyPop: null,
          popTicketB64: 'AQID',
          popManifestB64: 'BAUG',
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 });
    },
  });

  const relayBridge = {
    manager: {
      getClient: () => clientObj,
      openRpcSocketForUrl: () => ({ readyState: 1, send() {}, close() {} }),
      disposeSession: () => { clientObj = null; activeClients = 0; return true; },
    },
    fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    registerSession: (cfg) => {
      regCfg = cfg;
      clientObj = {
        isConnected: () => activeClients > 0 && !revoked && !displaced,
        isRevoked: () => revoked,
        isDisplaced: () => displaced,
        connect: async () => { activeClients = 1; },
      };
      return clientObj;
    },
    isRelayUrl: () => true,
    disposeAll: () => { clientObj = null; activeClients = 0; },
  };

  const svc = createDesktopRelayAccountService({
    relayBridge,
    getSecretStore: () => secretStore,
    accountClient,
    hostname: 'browser-live',
    platform: 'web',
    labelSuffix: 'Web',
  });
  const browserBridge = createRelayBrowserBridge({ serviceOverride: { relayBridge, svc } });

  const loginRes = await svc.login({ email: 'br@test.com', password: 'pw' });
  const d1 = loginRes.status.deviceId;
  assert.equal((await svc.connectInstance({ instanceId: 'inst_br', gwPubKeyHex })).ok, true);
  assert.deepEqual(authCalls, [d1]);
  assert.deepEqual(assignCalls, [d1]);

  // Simulate 4003 DEVICE_REVOKED from POP -> REST fallback via ensureRelayTunnelForUrl & fetchImpl MUST fail closed
  revoked = true;
  activeClients = 0;
  regCfg.onRevoked();
  await assert.rejects(
    () => browserBridge.ensureRelayTunnelForUrl('https://inst_br.relay.hermes.internal/api/model/options'),
    /4003 DEVICE_REVOKED/,
  );
  await assert.rejects(
    () => browserBridge.fetchImpl('https://inst_br.relay.hermes.internal/api/model/options', { method: 'GET' }),
    /4003 DEVICE_REVOKED/,
  );
  assert.equal(activeClients, 0);
  assert.equal(JSON.parse(storeMap.get('relay:client-identity:v2:u_br')).deviceId, d1);
  assert.deepEqual(authCalls, [d1]);
  assert.deepEqual(assignCalls, [d1]);

  // Explicit /__relay/reauthorize-device rotates D1->D2 and unlocks tunnel
  let reauthOut = null;
  await browserBridge.handleHttpRoute('/__relay/reauthorize-device', {}, (o) => { reauthOut = o; });
  assert.equal(reauthOut.ok, true);
  assert.notEqual(reauthOut.status.deviceId, d1);
  revoked = false;
  await browserBridge.ensureRelayTunnelForUrl('https://inst_br.relay.hermes.internal/api/model/options');
  assert.equal(activeClients, 1);

  // Simulate 4009 SESSION_DISPLACED -> ensureRelayTunnelForUrl & fetchImpl fail closed without auto-reconnect
  const authBefore4009 = authCalls.length;
  const assignBefore4009 = assignCalls.length;
  displaced = true;
  activeClients = 0;
  regCfg.onDisplaced();
  await assert.rejects(
    () => browserBridge.ensureRelayTunnelForUrl('https://inst_br.relay.hermes.internal/api/model/options'),
    /4009 SESSION_DISPLACED/,
  );
  await assert.rejects(
    () => browserBridge.fetchImpl('https://inst_br.relay.hermes.internal/api/model/options', { method: 'GET' }),
    /4009 SESSION_DISPLACED/,
  );
  assert.equal(authCalls.length, authBefore4009);
  assert.equal(assignCalls.length, assignBefore4009);

  // R2-1: Connected tunnel whose revocation is observed via passive getStatus() BEFORE POP WS close arrives -> 0 transport fetchImpl calls
  displaced = false;
  assert.equal((await svc.connectInstance({ instanceId: 'inst_br', gwPubKeyHex })).ok, true);
  assert.equal(activeClients, 1);
  let transportFetchCalls = 0;
  relayBridge.fetchImpl = async () => { transportFetchCalls += 1; return new Response('ok', { status: 200 }); };
  // Make /v1/me report current deviceId as revoked while activeClients is still 1 (WS close not yet delivered)
  const currDev = JSON.parse(storeMap.get('relay:client-identity:v2:u_br')).deviceId;
  authCalls[0] = currDev;
  revoked = true;
  await svc.getStatus();
  await assert.rejects(
    () => browserBridge.fetchImpl('https://inst_br.relay.hermes.internal/api/status', { method: 'GET' }),
    /4003 DEVICE_REVOKED/,
  );
  assert.equal(transportFetchCalls, 0);
});
