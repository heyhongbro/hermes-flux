/**
 * 确定性 PR 视觉预览 Mock 网关与控制面 Harness (Seeded Preview Harness)
 *
 * 【设计意图 (Why)】
 *   PR UI 预览录制需要在无真实后端凭据、无外网请求的情况下，展示高保真且
 *   100% 确定性的中英文对话、Markdown 表格/代码块、工具调用卡片、成果物预览卡片、
 *   多网关在线/离线状态以及 Cloud Relay 账号状态。
 *   独立于 `e2e/l3/harness/` 维护，不修改任何 L3 测试基础设施。
 */

import crypto from 'node:crypto';
import http from 'node:http';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// 确定性 1x1 品牌金与深青色 PNG（用于头像与成果物图片缩略图）
const SAMPLE_PNG_GOLD_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const SAMPLE_PNG_CYAN_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const SAMPLE_HTML_DELIVERABLE = `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Hermes Flux Preview Report</title></head>
<body style="font-family: system-ui, sans-serif; padding: 24px; background: #14161b; color: #f4f4f6;">
  <h1>Architecture &amp; Latency Summary</h1>
  <p>Deterministic seeded deliverable preview artifact.</p>
  <table border="1" cellpadding="6" cellspacing="0">
    <tr><th>Route</th><th>Median RTT</th><th>Loss</th></tr>
    <tr><td>LAN Direct</td><td>4 ms</td><td>0%</td></tr>
    <tr><td>Cloud Relay</td><td>38 ms</td><td>0%</td></tr>
  </table>
</body>
</html>`;

const SAMPLE_MD_DELIVERABLE = `# Relay Benchmark Summary

- Noise_IK handshake: **12 ms**
- Yamux stream multiplex overhead: **< 1 ms**
- Status: **Healthy**
`;

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x81, len]);
  } else if (len < 65536) {
    hdr = Buffer.from([0x81, 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x81;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, payload]);
}

function encodeWsPongFrame(payload) {
  const len = Math.min(payload.length, 125);
  return Buffer.concat([Buffer.from([0x8a, len]), payload.subarray(0, len)]);
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let cursor = offset + 2;
    if (len === 126) {
      if (cursor + 2 > buffer.length) break;
      len = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (len === 127) {
      if (cursor + 8 > buffer.length) break;
      len = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskBytes = masked ? 4 : 0;
    if (cursor + maskBytes + len > buffer.length) break;
    const payload = Buffer.from(buffer.subarray(cursor + maskBytes, cursor + maskBytes + len));
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      for (let i = 0; i < len; i += 1) {
        payload[i] ^= mask[i & 3];
      }
    }
    frames.push({ opcode, payload });
    offset = cursor + maskBytes + len;
  }
  return { frames, remaining: buffer.subarray(offset) };
}

function readJsonReqBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(text ? JSON.parse(text) : {});
      // gate-degrade: 无效请求体降级为空对象，由下游字段校验返回明确 401/400
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': body.length,
    ...extraHeaders,
  });
  res.end(body);
}

async function closeHttpServerBounded(server, sockets, timeoutMs = 2000) {
  for (const s of sockets) {
    try {
      s.destroy();
    // gate-degrade: 套接字关闭时可能已断开，忽略销毁异常确保停机流程继续
    } catch {
      // socket already closed
    }
  }
  sockets.clear();
  server.closeAllConnections?.();
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      resolve(undefined);
    }, timeoutMs);
    server.close(() => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

function buildSeededFixtureData(tag, baseTsSec) {
  const sessions = [
    {
      id: `${tag}-sess-zh-rich`,
      title: '工作区架构与质量门禁分析',
      botName: 'default',
      profile: 'default',
      timestamp: baseTsSec - 120,
      last_active: new Date((baseTsSec - 120) * 1000).toISOString(),
      preview: '已完成核心模块扫描，生成可视化架构报告与延迟趋势图。',
      archived: false,
    },
    {
      id: `${tag}-sess-en-relay`,
      title: 'Relay E2EE Tunnel Benchmark',
      botName: 'architect',
      profile: 'architect',
      timestamp: baseTsSec - 480,
      last_active: new Date((baseTsSec - 480) * 1000).toISOString(),
      preview: 'Noise_IK + Yamux latency report across LAN and Cloud Relay.',
      archived: false,
    },
    {
      id: `${tag}-sess-bilingual`,
      title: 'Design Tokens & i18n Parity',
      botName: 'default',
      profile: 'default',
      timestamp: baseTsSec - 1200,
      last_active: new Date((baseTsSec - 1200) * 1000).toISOString(),
      preview: 'All 13 dictionary modules verified with zero missing keys.',
      archived: false,
    },
  ];

  const archivedSessions = [
    {
      id: `${tag}-done-release`,
      title: 'v0.1.4 Release Signing Verification',
      botName: 'default',
      profile: 'default',
      timestamp: baseTsSec - 86400,
      last_active: new Date((baseTsSec - 86400) * 1000).toISOString(),
      preview: 'Windows & macOS signing checks passed.',
      archived: true,
    },
  ];

  const messagesBySession = new Map([
    [
      sessions[0].id,
      [
        {
          row_id: 1,
          role: 'user',
          content: '请帮我分析当前工作区的分层架构、静态门禁健康度，并产出路由延迟报告。',
          timestamp: baseTsSec - 180,
        },
        {
          row_id: 2,
          role: 'assistant',
          thinking:
            '正在按依赖方向核查 packages/core -> packages/ui -> packages/desktop，并统计静态门禁与路由基准结果。',
          tool_calls: [
            {
              id: 'tc-preview-read',
              name: 'read_file',
              args: { path: 'packages/core/src/index.ts' },
              status: 'completed',
              output: 'Loaded 28 exported modules: RPC FSM, Relay Noise_IK, Deliverables, Cache.',
            },
            {
              id: 'tc-preview-gates',
              name: 'bash',
              args: { command: 'npm run gates' },
              status: 'completed',
              output: 'Gate 0-4 passed: 0 blocking violations.',
            },
          ],
          content: [
            '## 工作区架构核查报告',
            '',
            '已完成跨端核心包与桌面渲染层的静态检查，关键指标如下：',
            '',
            '| 检查项 | 当前状态 | 延迟 / 覆盖率 |',
            '| :--- | :--- | :--- |',
            '| 分层依赖方向 (`core -> ui -> shell`) | 正常 | 0 违规 |',
            '| 多网关隔离与凭据绑定 | 已启用 | 100% 校验 |',
            '| 路由质量仲裁 (LAN / Relay) | 健康 | 14 ms / 38 ms |',
            '',
            '### 核心路由仲裁片段',
            '',
            '```typescript',
            'const bestRoute = arbitrateRoute(candidates, {',
            '  preferCached: true,',
            '  maxProbeTimeoutMs: 1200,',
            '});',
            '```',
            '',
            '### 生成交付物',
            '- 架构汇总页面：已导出交互式 HTML 报告',
            '- 延迟分布图：已导出 PNG 对比图',
            '',
            'MEDIA:/workspace/reports/architecture-summary.html',
            'MEDIA:/workspace/charts/route-latency.png',
          ].join('\n'),
          timestamp: baseTsSec - 120,
        },
      ],
    ],
    [
      sessions[1].id,
      [
        {
          row_id: 1,
          role: 'user',
          content: 'Run a Noise_IK + Yamux benchmark across direct LAN and Cloud Relay routes.',
          timestamp: baseTsSec - 520,
        },
        {
          row_id: 2,
          role: 'assistant',
          thinking: 'Collecting application-layer RTT samples and verifying Noise_IK prologue binding.',
          tool_calls: [
            {
              id: 'tc-preview-bench',
              name: 'probe_routes',
              args: { target: 'inst_preview_online' },
              status: 'completed',
              output: 'LAN=4ms (healthy), Tailscale=19ms (healthy), Relay=38ms (healthy)',
            },
          ],
          content: [
            '## Noise_IK + Yamux Route Benchmark',
            '',
            'All candidate transports completed 3 RTT samples with **0% packet loss**:',
            '',
            '| Transport | Median RTT | Jitter | Health |',
            '| :--- | :--- | :--- | :--- |',
            '| `lan` Direct | `4 ms` | `0.8 ms` | Healthy |',
            '| `tailscale` | `19 ms` | `1.9 ms` | Healthy |',
            '| `relay` POP (E2EE) | `38 ms` | `2.4 ms` | Healthy |',
            '',
            '```json',
            '{ "cipher": "Noise_IK_25519_AESGCM_SHA256", "rekeyFrames": 1048576 }',
            '```',
            '',
            'MEDIA:/workspace/reports/relay-benchmark.md',
          ].join('\n'),
          timestamp: baseTsSec - 480,
        },
      ],
    ],
    [
      sessions[2].id,
      [
        {
          row_id: 1,
          role: 'user',
          content: 'Verify zh-CN and en-US localization parity.',
          timestamp: baseTsSec - 1260,
        },
        {
          row_id: 2,
          role: 'assistant',
          content:
            'All `zhDict` and `enDict` entries compile cleanly under TypeScript strict mode (`Record<I18nKey, string>`).',
          timestamp: baseTsSec - 1200,
        },
      ],
    ],
  ]);

  return { sessions, archivedSessions, messagesBySession };
}

async function createSeededGatewayNode(opts = {}) {
  const tag = opts.tag ?? 'PreviewGW';
  const installId = opts.installId ?? `install_preview_${tag.toLowerCase()}`;
  const username = opts.username ?? 'preview';
  const password = opts.password ?? 'preview-pass-123';
  const avatarBase64 = opts.avatarBase64 ?? SAMPLE_PNG_GOLD_B64;
  const fixedNowSec = 1_760_000_000;
  let activeModel = opts.initialModel ?? 'gpt-4o-mini';
  let activeProvider = opts.initialProvider ?? 'openai';

  const validCookies = new Set();
  const activeTickets = new Map();
  const wsSockets = new Set();
  const activeTurnTimers = new Map();
  const { sessions, archivedSessions, messagesBySession } = buildSeededFixtureData(tag, fixedNowSec);

  function hasValidCookie(req) {
    const raw = String(req.headers.cookie || '');
    return raw.split(';').some((pair) => validCookies.has(pair.trim()));
  }

  function buildModelPayload() {
    return {
      providers: [
        {
          slug: 'openai',
          name: 'OpenAI',
          authenticated: true,
          configured: true,
          is_current: activeProvider === 'openai',
          models: ['gpt-4o-mini', 'gpt-4.1', 'o3-mini'],
        },
        {
          slug: 'anthropic',
          name: 'Anthropic',
          authenticated: true,
          configured: true,
          is_current: activeProvider === 'anthropic',
          models: ['claude-sonnet-4-5', 'claude-haiku-4-5'],
        },
      ],
      model: activeModel,
      provider: activeProvider,
    };
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const p = urlObj.pathname;

    if (req.method === 'GET' && p === '/api/status') {
      return sendJson(res, 200, {
        overall: 'ok',
        gateway_running: true,
        auth_required: true,
        install_id: installId,
        version: '0.24.0-preview',
      });
    }

    if (req.method === 'POST' && p === '/auth/password-login') {
      const body = await readJsonReqBody(req);
      if (String(body.username || '') !== username || String(body.password || '') !== password) {
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }
      const cookiePair = `hermes_session=preview_${crypto.randomBytes(8).toString('hex')}`;
      validCookies.add(cookiePair);
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `${cookiePair}; Path=/; HttpOnly` },
      );
    }

    if (req.method === 'POST' && p === '/api/auth/ws-ticket') {
      if (!hasValidCookie(req)) {
        return sendJson(res, 401, { error: 'unauthorized' });
      }
      const ticket = `tkt_preview_${crypto.randomBytes(10).toString('hex')}`;
      activeTickets.set(ticket, { used: false });
      return sendJson(res, 200, { ticket });
    }

    if (req.method === 'GET' && p === '/api/sessions') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const arch = urlObj.searchParams.get('archived');
      return sendJson(res, 200, {
        sessions: arch === 'only' ? archivedSessions : sessions,
      });
    }

    const msgMatch = /^\/api\/sessions\/([^/]+)\/messages$/.exec(p);
    if (req.method === 'GET' && msgMatch) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const sid = decodeURIComponent(msgMatch[1]);
      const rows = messagesBySession.get(sid) || [];
      return sendJson(res, 200, {
        messages: rows,
        pagination: { returned: rows.length, total: rows.length },
      });
    }

    if (req.method === 'GET' && p === '/api/model/options') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, buildModelPayload());
    }

    if (req.method === 'GET' && p === '/api/config') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, {
        model: { default: activeModel, provider: activeProvider },
        gateway: { install_id: installId },
      });
    }

    if (req.method === 'GET' && p === '/api/providers/custom-endpoints') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, {
        endpoints: [
          {
            id: 'preview-studio',
            name: 'Studio Inference Gateway',
            base_url: 'https://llm-gateway.example.invalid/v1',
            model: 'studio-reasoner',
            models: ['studio-reasoner', 'studio-fast', 'studio-coder'],
            api_mode: 'chat_completions',
            discover_models: true,
            has_api_key: true,
            is_current: false,
            source: 'providers',
          },
        ],
      });
    }

    if (req.method === 'GET' && p === '/api/providers/oauth') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, {
        providers: [
          {
            id: 'xai-oauth',
            name: 'xAI Grok OAuth',
            flow: 'device_code',
            status: { logged_in: true, account_tier: 'SuperGrok' },
          },
          {
            id: 'qwen-cli',
            name: 'Qwen CLI',
            flow: 'external',
            cli_command: 'hermes auth login qwen',
            status: { logged_in: false },
          },
        ],
      });
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && (p === '/api/fs/download' || p === '/api/files/download')) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const targetPath = urlObj.searchParams.get('path') || '';
      if (targetPath.endsWith('.png')) {
        const buf = Buffer.from(SAMPLE_PNG_GOLD_B64, 'base64');
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': buf.length });
        return req.method === 'HEAD' ? res.end() : res.end(buf);
      }
      if (targetPath.endsWith('.html')) {
        const buf = Buffer.from(SAMPLE_HTML_DELIVERABLE, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length });
        return req.method === 'HEAD' ? res.end() : res.end(buf);
      }
      const buf = Buffer.from(SAMPLE_MD_DELIVERABLE, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Length': buf.length });
      return req.method === 'HEAD' ? res.end() : res.end(buf);
    }

    return sendJson(res, 404, { error: 'not found' });
  });

  server.on('upgrade', (req, socket) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    if (urlObj.pathname !== '/api/ws') {
      socket.destroy();
      return;
    }
    const ticket = urlObj.searchParams.get('ticket') || '';
    const ticketState = activeTickets.get(ticket);
    if (!ticketState || ticketState.used) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    ticketState.used = true;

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

    wsSockets.add(socket);
    const sendRpc = (obj) => {
      if (!socket.destroyed) socket.write(encodeWsTextFrame(JSON.stringify(obj)));
    };
    const sendNotification = (method, params) => sendRpc({ jsonrpc: '2.0', method, params });

    sendNotification('gateway.ready', {
      replay_epoch: '1',
      session_authority: true,
      heartbeat: 30,
      change_events: [],
    });

    let recvBuf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);
      const { frames, remaining } = parseWsFrames(recvBuf);
      recvBuf = remaining;
      for (const frame of frames) {
        if (frame.opcode === 0x08) {
          socket.end();
          return;
        }
        if (frame.opcode === 0x09) {
          if (!socket.destroyed) socket.write(encodeWsPongFrame(frame.payload));
          continue;
        }
        if (frame.opcode !== 0x01) continue;
        let rpc;
        try {
          rpc = JSON.parse(frame.payload.toString('utf8'));
        // gate-degrade: 忽略格式异常的 WebSocket 帧，保持预览通道不断开
        } catch {
          continue;
        }
        const { id, method, params = {} } = rpc;
        const replyOk = (result) => sendRpc({ jsonrpc: '2.0', id, result });

        switch (method) {
          case 'ping':
            replyOk({ pong: true });
            break;
          case 'client.capabilities':
            replyOk({ ok: true, protocol: 'hermes-gateway-v1' });
            break;
          case 'profiles.list':
            replyOk({
              install_id: installId,
              profiles: [
                {
                  name: 'default',
                  display_name: 'Hermes Preview',
                  is_default: true,
                  model: activeModel,
                  has_avatar: true,
                },
                {
                  name: 'architect',
                  display_name: '架构师 · Architect',
                  is_default: false,
                  model: 'claude-sonnet-4-5',
                  has_avatar: true,
                },
              ],
            });
            break;
          case 'profiles.get_asset':
            replyOk({
              found: true,
              mime: 'image/png',
              size: Buffer.from(avatarBase64, 'base64').length,
              data: avatarBase64,
            });
            break;
          case 'session.list':
            replyOk({ sessions });
            break;
          case 'session.create': {
            const newId = `${tag}-sess-${sessions.length + 1}`;
            const created = {
              id: newId,
              title: params.title || 'New Preview Chat',
              botName: params.profile || 'default',
              profile: params.profile || 'default',
              timestamp: Math.floor(Date.now() / 1000),
              last_active: new Date().toISOString(),
              preview: '',
              archived: false,
            };
            sessions.unshift(created);
            messagesBySession.set(newId, []);
            replyOk({ session_id: newId, session: created });
            break;
          }
          case 'session.resume': {
            const sid = String(params.session_id || sessions[0].id);
            const msgs = messagesBySession.get(sid) || [];
            replyOk({
              session_id: sid,
              stored_session_id: sid,
              resumed: true,
              running: false,
              message_count: msgs.length,
              messages: params.omit_messages ? [] : msgs,
            });
            break;
          }
          case 'session.events.since':
            replyOk({ events: [], latest_seq: 0 });
            break;
          case 'model.options':
            replyOk(buildModelPayload());
            break;
          case 'config.get':
            replyOk({
              model: { default: activeModel, provider: activeProvider },
              gateway: { install_id: installId },
            });
            break;
          case 'config.set':
            if (params.model) activeModel = String(params.model);
            if (params.provider) activeProvider = String(params.provider);
            replyOk({ ok: true });
            break;
          case 'projects.list':
            replyOk({ projects: [], active_id: null });
            break;
          case 'groups.list':
            replyOk({ rooms: [], next_offset: 0 });
            break;
          case 'prompt.submit': {
            const sid = String(params.session_id || sessions[0].id);
            const promptText = String(params.text || '');
            const existing = messagesBySession.get(sid) || [];
            const userRowId = existing.length + 1;
            const asstRowId = existing.length + 2;
            const turnId = `turn_preview_${Date.now()}`;
            const finalReply = `Preview Echo: ${promptText}`;
            existing.push({ row_id: userRowId, role: 'user', content: promptText, timestamp: Date.now() / 1000 });
            messagesBySession.set(sid, existing);
            replyOk({ status: 'streaming', session_id: sid, user_row_id: userRowId });

            sendNotification('event', {
              session_id: sid,
              type: 'message.start',
              payload: { turn_id: turnId },
            });
            sendNotification('event', {
              session_id: sid,
              type: 'message.delta',
              payload: { turn_id: turnId, text: 'Preview Echo: ', segment: 0, offset: 0 },
            });
            const timer = setTimeout(() => {
              activeTurnTimers.delete(sid);
              existing.push({
                row_id: asstRowId,
                role: 'assistant',
                content: finalReply,
                timestamp: Date.now() / 1000,
              });
              sendNotification('event', {
                session_id: sid,
                type: 'message.complete',
                payload: {
                  turn_id: turnId,
                  text: finalReply,
                  status: 'complete',
                  persisted_turn: {
                    user_row_id: userRowId,
                    final_assistant_row_id: asstRowId,
                    row_ids: [userRowId, asstRowId],
                  },
                },
              });
            }, 30);
            activeTurnTimers.set(sid, { timer, turnId });
            break;
          }
          case 'session.interrupt': {
            const sid = String(params.session_id || '');
            const pending = activeTurnTimers.get(sid);
            if (pending) {
              clearTimeout(pending.timer);
              activeTurnTimers.delete(sid);
              sendNotification('event', {
                session_id: sid,
                type: 'message.complete',
                payload: { turn_id: pending.turnId, text: 'Preview interrupted', status: 'interrupted' },
              });
            }
            replyOk({ status: 'interrupted', interrupted: true });
            break;
          }
          default:
            replyOk({});
            break;
        }
      }
    });

    socket.on('close', () => wsSockets.delete(socket));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    installId,
    username,
    password,
    getSessions: () => sessions.map((s) => ({ ...s })),
    close: async () => {
      for (const p of activeTurnTimers.values()) clearTimeout(p.timer);
      activeTurnTimers.clear();
      await closeHttpServerBounded(server, wsSockets);
    },
  };
}

async function createSeededControlPlane(opts = {}) {
  const password = opts.password ?? 'cloud-preview-pass';
  const users = new Map();
  const sessions = new Map();
  const sockets = new Set();

  const seededInstances = [
    {
      instanceId: 'inst_preview_online',
      installId: 'install_preview_online',
      hostname: 'studio-mac.local',
      displayName: 'Studio Gateway (Online)',
      online: true,
      hasRelay: true,
      endpoints: [
        { kind: 'lan', url: 'http://192.168.1.24:9119', priority: 1 },
        { kind: 'relay', url: 'https://inst_preview_online.relay.hermes.internal', priority: 2 },
      ],
      routePolicy: 'auto',
    },
    {
      instanceId: 'inst_preview_offline',
      installId: 'install_preview_offline',
      hostname: 'gpu-lab-node',
      displayName: 'Lab GPU Node (Offline)',
      online: false,
      hasRelay: true,
      endpoints: [
        { kind: 'relay', url: 'https://inst_preview_offline.relay.hermes.internal', priority: 1 },
      ],
      routePolicy: 'relay-only',
    },
  ];

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const p = urlObj.pathname;
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const userId = token ? sessions.get(token) : null;

    if (req.method === 'OPTIONS' && p === '/v1/telemetry/ingest') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
        Vary: 'Origin',
      });
      res.end();
      return;
    }

    if (req.method === 'POST' && p === '/v1/telemetry/ingest') {
      return sendJson(res, 202, { ok: true }, { 'Access-Control-Allow-Origin': '*' });
    }

    if (req.method === 'POST' && p === '/v1/auth/login') {
      const body = await readJsonReqBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || String(body.password || '') !== password) {
        return sendJson(res, 401, { error: 'INVALID_CREDENTIALS' });
      }
      const uid = `usr_preview_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 8)}`;
      users.set(uid, { userId: uid, email, role: 'user', planId: 'pro' });
      const tok = `tok_preview_${crypto.randomBytes(12).toString('hex')}`;
      sessions.set(tok, uid);
      return sendJson(res, 200, { ok: true, sessionToken: tok, user: users.get(uid) });
    }

    if (req.method === 'POST' && p === '/v1/auth/otp/request') {
      const body = await readJsonReqBody(req);
      return sendJson(res, 200, { ok: true, email: body.email, expiresInSec: 300 });
    }

    if (req.method === 'POST' && p === '/v1/auth/otp/verify') {
      const body = await readJsonReqBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (String(body.code || '') !== '123456') {
        return sendJson(res, 401, { error: 'INVALID_OTP' });
      }
      const uid = `usr_preview_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 8)}`;
      users.set(uid, { userId: uid, email, role: 'user', planId: 'pro' });
      const tok = `tok_preview_${crypto.randomBytes(12).toString('hex')}`;
      sessions.set(tok, uid);
      return sendJson(res, 200, { ok: true, sessionToken: tok, user: users.get(uid) });
    }

    if (req.method === 'POST' && p === '/v1/auth/logout') {
      if (token) sessions.delete(token);
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && p === '/v1/me') {
      if (!userId) return sendJson(res, 401, { error: 'UNAUTHORIZED' });
      const user = users.get(userId);
      return sendJson(res, 200, {
        ok: true,
        user,
        quotaPolicy: { policy_id: 'pro', max_monthly_bytes: 10 * 1024 * 1024 * 1024 },
        usage: { bytesTransferred: 1_420_000 },
        instances: seededInstances,
        devices: [
          {
            deviceId: 'dev_preview_web',
            name: 'PR Preview Browser',
            platform: 'web',
            lastSeenAt: 1_760_000_000_000,
          },
        ],
      });
    }

    if (req.method === 'POST' && p === '/v1/me/instances/direct') {
      if (!userId) return sendJson(res, 401, { error: 'UNAUTHORIZED' });
      const body = await readJsonReqBody(req);
      const installId = String(body.installId || body.install_id || 'inst_direct');
      return sendJson(res, 200, {
        ok: true,
        instanceId: `inst_direct_${installId}`,
        userId,
        installId,
        hostname: body.hostname || installId,
        displayName: body.displayName || null,
        online: false,
        hasRelay: false,
        endpoints: Array.isArray(body.endpoints) ? body.endpoints : [],
        routePolicy: body.routePolicy || 'auto',
      });
    }

    return sendJson(res, 404, { error: 'NOT_FOUND' });
  });

  server.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    password,
    close: () => closeHttpServerBounded(server, sockets),
  };
}

/**
 * 启动自包含的 PR 视觉预览 Mock 环境（主网关 + 备用网关 + Cloud Control Plane）。
 *
 * @param {{ username?: string, password?: string, cloudPassword?: string }} [opts]
 * @returns {Promise<{
 *   gatewayUrl: string,
 *   port: number,
 *   secondaryGatewayUrl: string,
 *   secondaryPort: number,
 *   controlPlaneUrl: string,
 *   username: string,
 *   password: string,
 *   cloudEmail: string,
 *   cloudPassword: string,
 *   sessions: Array<Record<string, unknown>>,
 *   close: () => Promise<void>
 * }>}
 */
export async function startSeededPreviewHarness(opts = {}) {
  const primary = await createSeededGatewayNode({
    tag: 'Primary',
    installId: 'install_preview_primary',
    username: opts.username ?? 'preview',
    password: opts.password ?? 'preview-pass-123',
    avatarBase64: SAMPLE_PNG_GOLD_B64,
  });

  let secondary = null;
  let controlPlane = null;
  try {
    secondary = await createSeededGatewayNode({
      tag: 'Secondary',
      installId: 'install_preview_secondary',
      username: opts.username ?? 'preview',
      password: opts.password ?? 'preview-pass-123',
      avatarBase64: SAMPLE_PNG_CYAN_B64,
    });
    controlPlane = await createSeededControlPlane({
      password: opts.cloudPassword ?? 'cloud-preview-pass',
    });
  } catch (err) {
    await secondary?.close();
    await controlPlane?.close();
    await primary.close();
    throw err;
  }

  return {
    gatewayUrl: primary.baseUrl,
    port: primary.port,
    secondaryGatewayUrl: secondary.baseUrl,
    secondaryPort: secondary.port,
    controlPlaneUrl: controlPlane.baseUrl,
    username: primary.username,
    password: primary.password,
    cloudEmail: 'preview@hermesflux.test',
    cloudPassword: controlPlane.password,
    sessions: primary.getSessions(),
    close: async () => {
      await Promise.allSettled([
        primary.close(),
        secondary.close(),
        controlPlane.close(),
      ]);
    },
  };
}
