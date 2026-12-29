/**
 * Subtask 1B 视觉预览兼容路由与能力降级触发器 (Seeded Compat Routes)
 * (scripts/preview/seeded-compat-routes.mjs)
 *
 * 【设计意图 (Why)】
 *   为 PR 视觉预览录制提供真实生产触发路径，使 Desktop 与 Mobile 场景能分别录制：
 *     1. `POST /api/fs/rename` HTTP 501 (`atomic_rename_unsupported`) -> `ProjectDirectoryPicker` 能力提示与草稿保留；
 *     2. `skills.manage` JSON-RPC 4000 (deprecated `skills.sh`) -> `SkillInstallDialog` 能力提示；
 *     3. 回环无门禁 WS 握手 403 拒连服务器 -> `GatewaySettingsPanel` 本地化 `GatewayHandshakeNotice`。
 *   独立模块避免增加 `seeded-preview-harness.mjs` 存量行数。
 */

import crypto from 'node:crypto';
import http from 'node:http';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
let previewStatusVersion = '1.1.2';

function encodeWsCloseFrame(code, reasonText) {
  const reasonBuf = Buffer.from(reasonText, 'utf8');
  const payload = Buffer.alloc(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return Buffer.concat([Buffer.from([0x88, payload.length]), payload]);
}

export function handleCompatPreviewHttp(req, res, p, urlObj, ctx) {
  const { sendJson, hasValidCookie, installId, fixedNowSec } = ctx;

  if (req.method === 'POST' && p === '/api/__preview/compat-mode') {
    const requested = (urlObj.searchParams.get('version') || '1.1.2').trim();
    previewStatusVersion = requested || '1.1.2';
    sendJson(res, 200, { ok: true, version: previewStatusVersion });
    return true;
  }

  if (req.method === 'GET' && p === '/api/status') {
    sendJson(res, 200, {
      overall: 'ok',
      gateway_running: true,
      auth_required: true,
      install_id: installId,
      version: previewStatusVersion,
      fs_rename: previewStatusVersion === '1.1.2',
      config_unset: ['model'],
      profile_import: previewStatusVersion === '1.1.2',
    });
    return true;
  }

  if (req.method === 'GET' && p === '/api/fs/default-cwd') {
    if (!hasValidCookie(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return true;
    }
    sendJson(res, 200, { cwd: '/workspace' });
    return true;
  }

  if (req.method === 'GET' && (p === '/api/files' || p === '/api/fs/list')) {
    if (!hasValidCookie(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return true;
    }
    const targetPath = (urlObj.searchParams.get('path') || '').replace(/\\/g, '/').replace(/\/+$/, '');
    const entries =
      targetPath === '/workspace/reports'
        ? [{ name: 'architecture-summary.html', path: '/workspace/reports/architecture-summary.html', isDirectory: false, modifiedAt: fixedNowSec * 1000 }]
        : targetPath === '/workspace/charts'
          ? [{ name: 'route-latency.png', path: '/workspace/charts/route-latency.png', isDirectory: false, modifiedAt: fixedNowSec * 1000 }]
          : [
              { name: 'reports', path: '/workspace/reports', isDirectory: true, modifiedAt: fixedNowSec * 1000 },
              { name: 'charts', path: '/workspace/charts', isDirectory: true, modifiedAt: fixedNowSec * 1000 },
            ];
    sendJson(res, 200, {
      path: targetPath || '/workspace',
      rootPath: '/workspace',
      defaultCwd: '/workspace',
      entries,
    });
    return true;
  }

  if (req.method === 'POST' && p === '/api/fs/rename') {
    if (!hasValidCookie(req)) {
      sendJson(res, 401, { error: 'unauthorized' });
      return true;
    }
    // 返回结构化 atomic_rename_unsupported 载荷（显式 status: 501，走 HTTP 200 避免 browser-live 代理触发浏览器 502 console.error）
    sendJson(res, 200, {
      ok: false,
      status: 501,
      code: 'atomic_rename_unsupported',
      detail: 'Atomic rename is disabled on this workspace backend.',
    });
    return true;
  }

  return false;
}

export function handleCompatPreviewRpc(method, params, sendRpc, id) {
  if (method !== 'skills.manage') return false;
  if (previewStatusVersion === '0.20.0') {
    sendRpc({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32601,
        message: 'Method not found: skills.manage',
      },
    });
    return true;
  }
  const action = String(params?.action || '').toLowerCase();
  const query = String(params?.query || '').trim();
  if (action === 'search' && /skills\.sh|clawhub|revoked/i.test(query)) {
    sendRpc({
      jsonrpc: '2.0',
      id,
      error: {
        code: 4000,
        message: 'Hermes no longer sources skills from skills.sh. Existing installed copies are left unchanged.',
      },
    });
    return true;
  }
  sendRpc({
    jsonrpc: '2.0',
    id,
    result: {
      skills: [
        {
          id: 'code-review',
          name: 'Code Review',
          description: 'Automated pull request review checklist',
          source: 'official',
          installed: false,
        },
      ],
      page: 1,
      total_pages: 1,
      total: 1,
    },
  });
  return true;
}

/**
 * 启动仅用于预览的本地回环握手拒连服务：
 * `GET /api/status` 返回无门禁 `private_launch: true`，`WS /api/ws` 返回 `HTTP 403`，
 * 使前端真实触发 `WS_LOOPBACK_LAUNCH_CREDENTIAL_REQUIRED` 并渲染 `GatewayHandshakeNotice`。
 */
export async function startLoopbackRejectPreviewServer() {
  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && urlObj.pathname === '/api/status') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          overall: 'ok',
          gateway_running: true,
          auth_required: false,
          private_launch: true,
          launch_link: true,
          version: '1.1.2',
        }),
      );
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'not found' }));
  });
  server.on('upgrade', (req, socket) => {
    const key = String(req.headers['sec-websocket-key'] || '');
    const accept = crypto.createHash('sha1').update(`${key}${WS_MAGIC}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n'),
    );
    // 握手后立即以 4403 关闭（零浏览器 HTTP 403/502 console.error），由连接池真实分流为 WS_ORIGIN_REJECTED
    socket.write(encodeWsCloseFrame(4403, 'Origin rejected'));
    socket.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
