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
import { createSeededKanbanHandler } from './seeded-kanban-routes.mjs';

export const PREVIEW_FIXED_NOW_MS = 1_760_000_000_000;
import {
  bytesToHex,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeNoiseNonce,
  encodeTunnelFrame,
  encodeYamuxFrame,
  generateX25519KeyPairRaw,
  NOISE_PROTOCOL_NAME,
  NoiseCipherState,
  SubstreamFrameAccumulator,
  x25519DhRaw,
  YAMUX_FLAG_ACK,
  YAMUX_FLAG_FIN,
  YAMUX_FLAG_SYN,
  YAMUX_TYPE_DATA,
  YAMUX_TYPE_PING,
  YamuxParser,
} from '@hermes-flux/core';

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

function encodeWsBinaryFrame(payload, opcode = 0x2) {
  const buf = Buffer.from(payload);
  const len = buf.length;
  let hdr;
  if (len < 126) {
    hdr = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    hdr = Buffer.from([0x80 | opcode, 126, (len >> 8) & 0xff, len & 0xff]);
  } else {
    hdr = Buffer.alloc(10);
    hdr[0] = 0x80 | opcode;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([hdr, buf]);
}

async function sha256Bytes(data) {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const out = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return new Uint8Array(out);
}

async function hkdf2(ck, ikm) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const prkKey = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prk = new Uint8Array(await subtle.sign('HMAC', prkKey, toAb(ikm)));
  const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
  const t2In = new Uint8Array(t1.length + 1);
  t2In.set(t1);
  t2In[t1.length] = 2;
  const t2 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)));
  return [t1, t2];
}

async function aesGcmEnc(keyBytes, nonceBytes, ad, pt) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const key = await subtle.importKey('raw', toAb(keyBytes), { name: 'AES-GCM' }, false, ['encrypt']);
  const out = await subtle.encrypt(
    { name: 'AES-GCM', iv: toAb(nonceBytes), additionalData: toAb(ad), tagLength: 128 },
    key,
    toAb(pt),
  );
  return new Uint8Array(out);
}

async function aesGcmDec(keyBytes, nonceBytes, ad, ct) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const key = await subtle.importKey('raw', toAb(keyBytes), { name: 'AES-GCM' }, false, ['decrypt']);
  const out = await subtle.decrypt(
    { name: 'AES-GCM', iv: toAb(nonceBytes), additionalData: toAb(ad), tagLength: 128 },
    key,
    toAb(ct),
  );
  return new Uint8Array(out);
}

function parseWsFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) !== 0;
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
    frames.push({ fin, opcode, payload });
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

  const cronJobs = [
    {
      job_id: `${tag}-cron-digest`,
      name: '每日架构健康巡检',
      profile: 'default',
      schedule: '0 9 * * 1-5',
      prompt: 'Run quality gates and summarize any newly introduced debt or failing invariants.',
      enabled: true,
      state: 'active',
      model: 'gpt-4o-mini',
      provider: 'openai',
      next_run_at: new Date((baseTsSec + 18 * 60) * 1000).toISOString(),
      last_run_at: new Date((baseTsSec - 24 * 3600) * 1000).toISOString(),
      last_status: 'ok',
    },
    {
      job_id: `${tag}-cron-paused`,
      name: 'Weekly Dependency Audit',
      profile: 'default',
      schedule: '0 10 * * 1',
      prompt: 'Check workspace lockfile and outdated dependencies.',
      enabled: false,
      state: 'paused',
      paused_at: new Date((baseTsSec - 3600) * 1000).toISOString(),
      paused_reason: 'Paused during release freeze',
      model: 'gpt-4.1',
      provider: 'openai',
    },
    {
      job_id: `${tag}-cron-relay-alert`,
      name: 'Relay POP Latency Probe',
      profile: 'architect',
      schedule: 'every 15m',
      prompt: 'Probe regional POP RTT and report handshake regressions.',
      enabled: true,
      state: 'error',
      last_status: 'error',
      last_error: 'POP ap-east-1 handshake timeout (408)',
      next_run_at: new Date((baseTsSec + 12 * 60) * 1000).toISOString(),
      model: 'claude-sonnet-4-5',
      provider: 'anthropic',
    },
  ];

  const cronBlueprints = [
    {
      id: 'bp-preview-gate-watch',
      title: 'Gate Health Digest',
      title_zh: '门禁健康日报',
      description: 'Audit quality gates and coverage trends on main.',
      description_zh: '巡检质量门禁与覆盖率波动并生成简报。',
      category: 'engineering',
      default_schedule: '0 9 * * 1-5',
      prompt: 'Run npm run gates and summarize findings.',
      profile: 'default',
    },
    {
      id: 'bp-preview-relay-monitor',
      title: 'Relay Route Monitor',
      title_zh: '中继路由监控',
      description: 'Track LAN, Tailscale, and Cloud Relay route jitter.',
      description_zh: '定期追踪 LAN、Tailscale 与 Cloud Relay 路由抖动。',
      category: 'monitoring',
      default_schedule: 'every 30m',
      prompt: 'Measure active route latency across registered gateways.',
      profile: 'architect',
    },
  ];

  const projects = [
    {
      id: `${tag}-proj-flux`,
      name: 'hermes-flux',
      primary_path: '/workspace/hermes-flux',
      path: '/workspace/hermes-flux',
    },
    {
      id: `${tag}-proj-cloud`,
      name: 'flux-cloud-platform',
      primary_path: '/workspace/flux-cloud-platform',
      path: '/workspace/flux-cloud-platform',
    },
  ];

  return { sessions, archivedSessions, messagesBySession, cronJobs, cronBlueprints, projects };
}

async function createSeededGatewayNode(opts = {}) {
  const tag = opts.tag ?? 'PreviewGW';
  const installId = opts.installId ?? `install_preview_${tag.toLowerCase()}`;
  const username = opts.username ?? 'preview';
  const password = opts.password ?? 'preview-pass-123';
  const avatarBase64 = opts.avatarBase64 ?? SAMPLE_PNG_GOLD_B64;
  const fixedNowMs = Number.isFinite(opts.fixedNowMs) ? opts.fixedNowMs : PREVIEW_FIXED_NOW_MS;
  const fixedNowSec = Math.floor(fixedNowMs / 1000);
  let virtualTick = 0;
  const nextFixedMs = () => fixedNowMs + (++virtualTick) * 1000;
  let activeModel = opts.initialModel ?? 'gpt-4o-mini';
  let activeProvider = opts.initialProvider ?? 'openai';
  const defaultKanbanHandler = createSeededKanbanHandler({ tag, fixedNowSec });
  const extraHttpHandlers = [
    ...(Array.isArray(opts.extraHttpHandlers) ? opts.extraHttpHandlers : []),
    defaultKanbanHandler,
  ];
  const extraRpcHandlers = opts.extraRpcHandlers && typeof opts.extraRpcHandlers === 'object' ? opts.extraRpcHandlers : {};

  const validCookies = new Set();
  const activeTickets = new Map();
  const wsSockets = new Set();
  const activeTurnTimers = new Map();
  let { sessions, archivedSessions, messagesBySession, cronJobs, cronBlueprints, projects } =
    buildSeededFixtureData(tag, fixedNowSec);

  function resetNodeState() {
    for (const p of activeTurnTimers.values()) clearTimeout(p.timer);
    activeTurnTimers.clear();
    validCookies.clear();
    activeTickets.clear();
    virtualTick = 0;
    activeModel = opts.initialModel ?? 'gpt-4o-mini';
    activeProvider = opts.initialProvider ?? 'openai';
    ({ sessions, archivedSessions, messagesBySession, cronJobs, cronBlueprints, projects } =
      buildSeededFixtureData(tag, fixedNowSec));
  }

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

    if (req.method === 'GET' && p === '/api/cron/jobs') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const profileFilter = (urlObj.searchParams.get('profile') || '').trim().toLowerCase();
      const filtered = profileFilter
        ? cronJobs.filter((job) => String(job.profile || 'default').toLowerCase() === profileFilter)
        : cronJobs;
      return sendJson(res, 200, { jobs: filtered, running: true });
    }

    if (req.method === 'GET' && (p === '/api/cron/blueprints' || p === '/api/blueprints')) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, { blueprints: cronBlueprints });
    }

    const cronRunMatch = /^\/api\/cron\/jobs\/([^/]+)\/run$/.exec(p);
    if (req.method === 'POST' && cronRunMatch) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const jobId = decodeURIComponent(cronRunMatch[1]);
      return sendJson(res, 200, { ok: true, job_id: jobId, status: 'completed', message: 'Preview run completed' });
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

    if (req.method === 'GET' && (p === '/api/files' || p === '/api/fs/list')) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const targetPath = (urlObj.searchParams.get('path') || '').replace(/\\/g, '/').replace(/\/+$/, '');
      const entries =
        targetPath === '/workspace/reports'
          ? [{ name: 'architecture-summary.html', path: '/workspace/reports/architecture-summary.html', isDirectory: false, modifiedAt: fixedNowSec * 1000 }]
          : targetPath === '/workspace/charts'
            ? [{ name: 'route-latency.png', path: '/workspace/charts/route-latency.png', isDirectory: false, modifiedAt: fixedNowSec * 1000 }]
            : [];
      return sendJson(res, 200, { path: targetPath || '/workspace', entries });
    }

    if (req.method === 'GET' && (p === '/api/fs/read-data-url' || p === '/api/files/read')) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const targetPath = urlObj.searchParams.get('path') || '';
      if (targetPath.endsWith('.png')) {
        return sendJson(res, 200, {
          dataUrl: `data:image/png;base64,${SAMPLE_PNG_GOLD_B64}`,
          mime: 'image/png',
          size: Buffer.from(SAMPLE_PNG_GOLD_B64, 'base64').length,
        });
      }
      if (targetPath.endsWith('.html')) {
        return sendJson(res, 200, {
          text: SAMPLE_HTML_DELIVERABLE,
          mime: 'text/html',
          size: Buffer.byteLength(SAMPLE_HTML_DELIVERABLE, 'utf8'),
        });
      }
      return sendJson(res, 200, {
        text: SAMPLE_MD_DELIVERABLE,
        mime: 'text/markdown',
        size: Buffer.byteLength(SAMPLE_MD_DELIVERABLE, 'utf8'),
      });
    }

    if (req.method === 'GET' && p === '/api/learning/graph') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const profile = (urlObj.searchParams.get('profile') || 'default').trim() || 'default';
      return sendJson(res, 200, {
        profile,
        nodes: [
          {
            id: 'skill:codebase-inspection',
            kind: 'skill',
            label: 'codebase-inspection',
            fullLabel: 'Codebase Inspection',
            preview: 'Inspect workspace layout and components',
            category: 'engineering',
            date: '2026-12-10',
            uses: 14,
            meta: 'engineering · x14',
            skillName: 'codebase-inspection',
          },
          {
            id: 'skill:ui-audit',
            kind: 'skill',
            label: 'ui-audit',
            fullLabel: 'UI Design Audit',
            preview: 'Check design system contrast and spacing',
            category: 'design',
            date: '2026-12-11',
            uses: 8,
            meta: 'design · x8',
            skillName: 'ui-audit',
          },
          {
            id: `memory:${profile}:1`,
            kind: 'memory',
            label: 'Design tokens',
            fullLabel: 'Use semantic tokens for surfaces and typography',
            preview: 'Use semantic tokens for surfaces and typography',
            category: 'design',
            date: '2026-12-11',
            uses: 5,
            meta: 'design · x5',
          },
          {
            id: `memory:${profile}:2`,
            kind: 'memory',
            label: 'Layered boundaries',
            fullLabel: 'Keep React primitives free of business color overrides',
            preview: 'Keep React primitives free of business color overrides',
            category: 'architecture',
            date: '2026-12-12',
            uses: 3,
            meta: 'architecture · x3',
          },
        ],
        edges: [
          { source: 'skill:codebase-inspection', target: 'skill:ui-audit', kind: 'skill-link' },
          { source: `memory:${profile}:1`, target: 'skill:ui-audit', kind: 'mention' },
          { source: `memory:${profile}:2`, target: 'skill:codebase-inspection', kind: 'mention' },
        ],
      });
    }

    if (req.method === 'GET' && p === '/api/learning/node') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const profile = (urlObj.searchParams.get('profile') || 'default').trim() || 'default';
      const id = (urlObj.searchParams.get('id') || 'skill:codebase-inspection').trim();
      return sendJson(res, 200, {
        ok: true,
        node: {
          id,
          profile,
          kind: id.startsWith('memory:') ? 'memory' : 'skill',
          label: id.replace(/^(?:skill:|memory:[^:]+:)/, ''),
          content: `# ${id}\n\nSeeded learning note for preview validation.`,
        },
      });
    }

    for (const handler of extraHttpHandlers) {
      const handled = await handler(req, res, urlObj, { sendJson, readJsonReqBody, hasValidCookie, fixedNowMs, fixedNowSec });
      if (handled) return;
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
            replyOk({ install_id: installId, profiles: [
              { name: 'default', display_name: 'Hermes Preview', is_default: true, model: activeModel, has_avatar: true },
              { name: 'architect', display_name: '架构师 · Architect', is_default: false, model: 'claude-sonnet-4-5', has_avatar: true },
            ] });
            break;
          case 'profiles.describe': {
            const architect = params.name === 'architect';
            replyOk(architect || params.name === 'default' ? {
              name: params.name,
              description: architect ? '架构评审与技术方案' : '工作区助手',
              soul: 'Read project context before suggesting changes.',
              model: architect ? { provider: 'anthropic', default: 'claude-sonnet-4-5' } : { provider: activeProvider, default: activeModel },
              toolsets: [{ name: 'file', label: 'Files', enabled: true, tool_count: 3 }],
              skills: [], mcp_servers: [],
            } : {});
            break;
          }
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
            const nowMs = nextFixedMs();
            const created = {
              id: newId,
              title: params.title || 'New Preview Chat',
              botName: params.profile || 'default',
              profile: params.profile || 'default',
              timestamp: Math.floor(nowMs / 1000),
              last_active: new Date(nowMs).toISOString(),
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
            replyOk({ projects, active_id: projects[0]?.id ?? null });
            break;
          case 'cron.status':
            replyOk({ status: 'completed', message: 'Preview run completed' });
            break;
          case 'cron.submit':
            replyOk({
              ok: true,
              status: 'completed',
              job_id: String(params.name || params.job_id || cronJobs[0]?.job_id || ''),
              session_id: `${tag}-sess-cron`,
              admission_id: `${tag}-adm-cron`,
              message: 'Preview run completed',
            });
            break;
          case 'cron.cancel':
            replyOk({ ok: true, status: 'cancelled' });
            break;
          case 'cron.manage': {
            const action = String(params.action || 'list').toLowerCase();
            const targetId = String(params.name || params.job_id || '');
            if (action === 'list') {
              const profileFilter = String(params.profile || '').trim().toLowerCase();
              const filtered = profileFilter
                ? cronJobs.filter((j) => String(j.profile || 'default').toLowerCase() === profileFilter)
                : cronJobs;
              replyOk({ success: true, jobs: filtered, gateway_running: true });
              break;
            }
            if (action === 'pause' || action === 'resume') {
              const target = cronJobs.find((j) => j.job_id === targetId || j.name === targetId);
              if (target) {
                target.enabled = action === 'resume';
                target.state = target.enabled ? 'active' : 'paused';
                if (!target.enabled) {
                  target.paused_at = new Date(nextFixedMs()).toISOString();
                  target.paused_reason = 'Paused in preview';
                } else {
                  delete target.paused_at;
                  delete target.paused_reason;
                }
              }
              replyOk({ success: true, job: target ?? null });
              break;
            }
            if (action === 'remove') {
              const idx = cronJobs.findIndex((j) => j.job_id === targetId || j.name === targetId);
              if (idx >= 0) cronJobs.splice(idx, 1);
              replyOk({ success: true });
              break;
            }
            if (action === 'add') {
              const created = {
                job_id: `${tag}-cron-${cronJobs.length + 1}`,
                name: String(params.name || 'Preview Scheduled Job'),
                profile: String(params.profile || 'default'),
                schedule: String(params.schedule || 'every 1h'),
                prompt: String(params.prompt || ''),
                enabled: true,
                state: 'active',
                next_run_at: new Date(nextFixedMs() + 3600_000).toISOString(),
              };
              cronJobs.unshift(created);
              replyOk({ success: true, job: created });
              break;
            }
            replyOk({ success: true });
            break;
          }
          case 'groups.list':
            replyOk({ rooms: [], next_offset: 0 });
            break;
          case 'prompt.submit': {
            const sid = String(params.session_id || sessions[0].id);
            const promptText = String(params.text || '');
            const existing = messagesBySession.get(sid) || [];
            const userRowId = existing.length + 1;
            const asstRowId = existing.length + 2;
            const turnNowMs = nextFixedMs();
            const turnId = `turn_preview_${turnNowMs}`;
            const finalReply = `Preview Echo: ${promptText}`;
            existing.push({ row_id: userRowId, role: 'user', content: promptText, timestamp: turnNowMs / 1000 });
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
                timestamp: nextFixedMs() / 1000,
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
            if (typeof extraRpcHandlers[method] === 'function') {
              replyOk(extraRpcHandlers[method](params, { fixedNowMs, fixedNowSec }));
            } else {
              replyOk({});
            }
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
    resetState: resetNodeState,
    close: async () => {
      for (const p of activeTurnTimers.values()) clearTimeout(p.timer);
      activeTurnTimers.clear();
      await closeHttpServerBounded(server, wsSockets);
    },
  };
}

async function createSeededPopServer({ instanceId, targetGatewayBaseUrl, gwKp, authorizedClients }) {
  const popSockets = new Set();
  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end('POP WS only');
  });

  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    const reqKey = String(req.headers['sec-websocket-key'] || '');
    if (!reqKey) {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(`${reqKey}${WS_MAGIC}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    );
    popSockets.add(socket);

    let wsBuf = Buffer.alloc(0);
    let fragChunks = [];
    let clientId = 'cli_preview';
    let clientPubKey = null;
    let respSend = null;
    let respRecv = null;
    const respParser = new YamuxParser();
    const httpStreams = new Map();
    const wsStreams = new Map();
    const streamAccumulators = new Map();
    let queue = Promise.resolve();

    const sendTunnelFrame = (body) => {
      if (socket.destroyed) return;
      const bytes = encodeTunnelFrame({ version: 1, clientId, transportEpoch: 0, body });
      socket.write(encodeWsBinaryFrame(bytes, 0x2));
    };

    const sendEncryptedYamux = async (frameType, flags, streamId, length, data = new Uint8Array(0)) => {
      if (!respSend || socket.destroyed) return;
      const yf = encodeYamuxFrame({ frameType, flags, streamId, length, data });
      const ct = await respSend.encrypt(yf);
      sendTunnelFrame({ kind: 'noiseData', value: { ciphertext: ct } });
    };

    const sendSubstream = async (streamId, subFrame, flags = 0) => {
      const payload = encodeLengthPrefixedSubstream(subFrame);
      await sendEncryptedYamux(YAMUX_TYPE_DATA, flags, streamId, payload.length, payload);
    };

    const handleHttpRequest = async (streamId, head, bodyChunks) => {
      const qs = head.query ? `?${head.query}` : '';
      const targetUrl = `${targetGatewayBaseUrl}${head.path}${qs}`;
      const headers = new Headers();
      for (const h of head.headers || []) {
        const lower = String(h.name || '').toLowerCase();
        if (lower === 'host' || lower === 'content-length') continue;
        headers.append(h.name, h.value);
      }
      const method = String(head.method || 'GET').toUpperCase();
      const bodyBuf = bodyChunks.length > 0 ? Buffer.concat(bodyChunks) : undefined;
      const upstreamRes = await fetch(targetUrl, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : bodyBuf,
      });

      const resHeaders = [];
      const setCookies = typeof upstreamRes.headers.getSetCookie === 'function'
        ? upstreamRes.headers.getSetCookie()
        : [];
      for (const sc of setCookies) {
        resHeaders.push({ name: 'set-cookie', value: sc });
      }
      upstreamRes.headers.forEach((value, name) => {
        if (name.toLowerCase() === 'set-cookie') return;
        resHeaders.push({ name, value });
      });

      const resBytes = new Uint8Array(await upstreamRes.arrayBuffer());
      const hasBody = resBytes.length > 0;
      await sendSubstream(
        streamId,
        { payload: { kind: 'httpResHead', value: { status: upstreamRes.status, headers: resHeaders, hasBody } } },
        hasBody ? 0 : YAMUX_FLAG_FIN,
      );
      if (hasBody) {
        await sendSubstream(
          streamId,
          { payload: { kind: 'httpBodyChunk', value: { data: resBytes, eof: true } } },
          YAMUX_FLAG_FIN,
        );
      }
    };

    const handleWsOpen = (streamId, openVal) => {
      const qs = openVal.query ? `?${openVal.query}` : '';
      const gwWsBase = targetGatewayBaseUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:');
      const upstreamWs = new WebSocket(`${gwWsBase}${openVal.path}${qs}`);
      wsStreams.set(streamId, upstreamWs);
      upstreamWs.addEventListener('open', () => {
        queue = queue.then(() =>
          sendSubstream(streamId, { payload: { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } } }),
        );
      });
      upstreamWs.addEventListener('message', (ev) => {
        const dataBytes =
          typeof ev.data === 'string'
            ? new TextEncoder().encode(ev.data)
            : new Uint8Array(ev.data instanceof ArrayBuffer ? ev.data : []);
        queue = queue.then(() =>
          sendSubstream(streamId, {
            payload: { kind: 'wsFrame', value: { isBinary: typeof ev.data !== 'string', data: dataBytes } },
          }),
        );
      });
      upstreamWs.addEventListener('close', (ev) => {
        wsStreams.delete(streamId);
        queue = queue.then(() =>
          sendSubstream(
            streamId,
            { payload: { kind: 'wsClose', value: { code: ev.code || 1000, reason: ev.reason || '' } } },
            YAMUX_FLAG_FIN,
          ),
        );
      });
      upstreamWs.addEventListener('error', () => {
        wsStreams.delete(streamId);
        queue = queue.then(() =>
          sendSubstream(
            streamId,
            { payload: { kind: 'wsOpenAck', value: { ok: false, status: 502, errorMessage: 'Upstream WS error' } } },
            YAMUX_FLAG_FIN,
          ),
        );
      });
    };

    const handleTunnelBytes = async (raw) => {
      const tf = decodeTunnelFrame(raw);
      if (tf.clientId) clientId = tf.clientId;
      if (tf.body?.kind === 'authHello') {
        sendTunnelFrame({
          kind: 'quotaState',
          value: {
            throttled: false,
            sustainedBps: 10_000_000,
            throttledBps: 1_000_000,
            recommendedChunkBytes: 16384,
            recommendedWindowBytes: 65536,
            monthlyRemainingBytes: 10_000_000_000,
            attachmentWarnBytes: 25_000_000,
          },
        });
        sendTunnelFrame({ kind: 'authAck', value: { ok: true, popId: 'pop-preview-1', errorCode: '' } });
        return;
      }
      if (tf.body?.kind === 'connectReq') {
        sendTunnelFrame({ kind: 'connectAck', value: { ok: true, errorCode: '' } });
        return;
      }
      if (tf.body?.kind === 'noiseData' && !respSend) {
        const msg1 = tf.body.value.ciphertext;
        const re = msg1.subarray(0, 32);
        const encS = msg1.subarray(32, 80);
        const encP1 = msg1.subarray(80, 96);

        let matchedClientPub = null;
        let decryptedSI = null;
        let finalH = null;
        let finalCk = null;

        for (const pubHex of authorizedClients.keys()) {
          const candPub = new Uint8Array(Buffer.from(pubHex, 'hex'));
          try {
            const prologue = encodeCanonicalPrologue({
              version: '1',
              instanceId,
              clientPubKey: candPub,
              gwPubKey: gwKp.publicKeyRaw,
              tunnelKind: 'client_admin',
            });
            const h0 = new Uint8Array(32);
            h0.set(NOISE_PROTOCOL_NAME);
            let ck = Uint8Array.from(h0);
            let h = await sha256Bytes(Uint8Array.from([...h0, ...prologue]));
            h = await sha256Bytes(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
            h = await sha256Bytes(Uint8Array.from([...h, ...re]));
            let k;
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
            const sI = await aesGcmDec(k, encodeNoiseNonce(0n), h, encS);
            h = await sha256Bytes(Uint8Array.from([...h, ...encS]));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
            await aesGcmDec(k, encodeNoiseNonce(0n), h, encP1);
            h = await sha256Bytes(Uint8Array.from([...h, ...encP1]));
            matchedClientPub = candPub;
            decryptedSI = sI;
            finalH = h;
            finalCk = ck;
            break;
          // gate-degrade: 尝试下一个已授权客户端公钥以完成 Noise_IK 匹配
          } catch {
            // try next key
          }
        }
        if (!matchedClientPub || !decryptedSI || !finalH || !finalCk) {
          socket.destroy();
          return;
        }
        clientPubKey = matchedClientPub;
        const eR = await generateX25519KeyPairRaw();
        let h = await sha256Bytes(Uint8Array.from([...finalH, ...eR.publicKeyRaw]));
        let ck = finalCk;
        let k;
        [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
        [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, decryptedSI));
        const encP2 = await aesGcmEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
        const [cI2R, cR2I] = await hkdf2(ck, new Uint8Array(0));
        respRecv = new NoiseCipherState(cI2R);
        respSend = new NoiseCipherState(cR2I);

        const msg2 = new Uint8Array(48);
        msg2.set(eR.publicKeyRaw, 0);
        msg2.set(encP2, 32);
        sendTunnelFrame({ kind: 'noiseData', value: { ciphertext: msg2 } });
        return;
      }
      if (tf.body?.kind === 'noiseData' && respRecv && clientPubKey) {
        const pt = await respRecv.decrypt(tf.body.value.ciphertext);
        for (const yf of respParser.push(pt)) {
          if (yf.frameType === YAMUX_TYPE_PING && (yf.flags & YAMUX_FLAG_SYN) !== 0) {
            await sendEncryptedYamux(YAMUX_TYPE_PING, YAMUX_FLAG_ACK, 0, yf.length);
            continue;
          }
          if (yf.frameType !== YAMUX_TYPE_DATA) continue;
          let acc = streamAccumulators.get(yf.streamId);
          if (!acc) {
            acc = new SubstreamFrameAccumulator();
            streamAccumulators.set(yf.streamId, acc);
          }
          for (const sf of acc.push(yf.data)) {
            const p = sf.payload;
            if (!p) continue;
            if (p.kind === 'httpReqHead') {
              const entry = { head: p.value, chunks: [] };
              if (!p.value.hasBody) {
                await handleHttpRequest(yf.streamId, entry.head, entry.chunks);
              } else {
                httpStreams.set(yf.streamId, entry);
              }
            } else if (p.kind === 'httpBodyChunk') {
              const entry = httpStreams.get(yf.streamId);
              if (entry) {
                entry.chunks.push(Buffer.from(p.value.data));
                if (p.value.eof) {
                  httpStreams.delete(yf.streamId);
                  await handleHttpRequest(yf.streamId, entry.head, entry.chunks);
                }
              }
            } else if (p.kind === 'wsOpen') {
              handleWsOpen(yf.streamId, p.value);
            } else if (p.kind === 'wsFrame') {
              const upstreamWs = wsStreams.get(yf.streamId);
              if (upstreamWs && upstreamWs.readyState === WebSocket.OPEN) {
                if (p.value.isBinary) {
                  upstreamWs.send(p.value.data);
                } else {
                  upstreamWs.send(new TextDecoder().decode(p.value.data));
                }
              }
            } else if (p.kind === 'wsClose') {
              const upstreamWs = wsStreams.get(yf.streamId);
              wsStreams.delete(yf.streamId);
              if (upstreamWs) {
                try {
                  upstreamWs.close(p.value.code || 1000, p.value.reason || '');
                // gate-degrade: 上游 WS 关闭时可能已断开
                } catch {
                  // already closed
                }
              }
            }
          }
        }
      }
    };

    socket.on('data', (chunk) => {
      wsBuf = Buffer.concat([wsBuf, chunk]);
      const parsed = parseWsFrames(wsBuf);
      wsBuf = parsed.remaining;
      for (const f of parsed.frames) {
        if (f.opcode === 0x8) {
          socket.end();
          return;
        }
        if (f.opcode === 0x9) {
          socket.write(encodeWsBinaryFrame(f.payload, 0xa));
          continue;
        }
        if (f.opcode === 0x2 || f.opcode === 0x0) {
          fragChunks.push(f.payload);
          if (f.fin) {
            const full = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks);
            fragChunks = [];
            queue = queue.then(() => handleTunnelBytes(new Uint8Array(full))).catch(() => {
              try { socket.destroy(); } catch {}
            });
          }
        }
      }
    });

    socket.on('close', () => {
      popSockets.delete(socket);
      for (const uws of wsStreams.values()) {
        try { uws.close(); } catch {}
      }
      wsStreams.clear();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    wsUrl: `ws://127.0.0.1:${port}/v1/tunnel/client`,
    close: () => closeHttpServerBounded(server, popSockets),
  };
}

async function createSeededControlPlane(opts = {}) {
  const password = opts.password ?? 'cloud-preview-pass';
  const primaryGateway = opts.primaryGateway;
  const users = new Map();
  const sessions = new Map();
  const sockets = new Set();
  const authorizedClients = new Map();
  const gwKp = await generateX25519KeyPairRaw();
  const gwPubKeyHex = bytesToHex(gwKp.publicKeyRaw);
  const onlineInstanceId = 'inst_preview_online';
  const pop = await createSeededPopServer({
    instanceId: onlineInstanceId,
    targetGatewayBaseUrl: primaryGateway.baseUrl,
    gwKp,
    authorizedClients,
  });

  const seededInstances = [
    {
      instanceId: onlineInstanceId,
      installId: primaryGateway.installId,
      hostname: 'studio-mac.local',
      displayName: 'Studio Gateway (Online)',
      gwPubKeyHex,
      keyEpoch: 1,
      online: true,
      hasRelay: true,
      activePopId: 'pop-preview-1',
      activePopRegion: 'us-west-1',
      activePopHealthy: true,
      lastSeenMs: 1_760_000_000_000,
      endpoints: [
        {
          id: 'ep_relay_preview',
          kind: 'relay',
          url: `https://${onlineInstanceId}.relay.hermes.internal`,
          priority: 1,
          enabled: true,
        },
      ],
      routePolicy: 'relay-only',
    },
    {
      instanceId: 'inst_preview_offline',
      installId: 'install_preview_offline',
      hostname: 'gpu-lab-node',
      displayName: 'Lab GPU Node (Offline)',
      online: false,
      hasRelay: false,
      endpoints: [],
      routePolicy: 'auto',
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
      const devices = [...authorizedClients.values()];
      return sendJson(res, 200, {
        ok: true,
        user,
        quotaPolicy: { policy_id: 'pro', max_monthly_bytes: 10 * 1024 * 1024 * 1024 },
        usage: { bytesTransferred: 1_420_000 },
        instances: seededInstances.map((inst) => ({ ...inst, devices })),
        devices: [
          ...devices,
          {
            deviceId: 'dev_preview_web',
            name: 'PR Preview Browser',
            platform: 'web',
            lastSeenAt: 1_760_000_000_000,
          },
        ],
      });
    }

    const authDevMatch = /^\/v1\/instances\/([^/]+)\/devices$/.exec(p);
    if (req.method === 'POST' && authDevMatch) {
      if (!userId) return sendJson(res, 401, { error: 'UNAUTHORIZED' });
      const body = await readJsonReqBody(req);
      const pubHex = String(body.client_pub_key_hex || '').trim().toLowerCase();
      const dev = {
        deviceId: String(body.device_id || `dev_preview_${crypto.randomBytes(4).toString('hex')}`),
        userId,
        instanceId: decodeURIComponent(authDevMatch[1]),
        clientPubKeyHex: pubHex,
        label: String(body.label || 'preview-browser'),
        revokedAtMs: null,
        revocationEpoch: 0,
      };
      authorizedClients.set(pubHex, dev);
      return sendJson(res, 200, { ok: true, device: dev });
    }

    if (req.method === 'POST' && p === '/v1/scheduler/assign') {
      if (!userId) return sendJson(res, 401, { error: 'UNAUTHORIZED' });
      return sendJson(res, 200, {
        primaryPop: {
          popId: 'pop-preview-1',
          wsUrl: pop.wsUrl,
          regionId: 'us-west-1',
        },
        standbyPop: null,
        popTicketB64: Buffer.from('preview-pop-ticket').toString('base64'),
        popManifestB64: '',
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
    onlineInstanceId,
    resetState: () => {
      users.clear();
      sessions.clear();
      authorizedClients.clear();
    },
    close: async () => {
      await Promise.allSettled([
        pop.close(),
        closeHttpServerBounded(server, sockets),
      ]);
    },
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
  const fixedNowMs = Number.isFinite(opts.fixedNowMs) ? opts.fixedNowMs : PREVIEW_FIXED_NOW_MS;
  const primary = await createSeededGatewayNode({
    tag: 'Primary',
    installId: 'install_preview_primary',
    username: opts.username ?? 'preview',
    password: opts.password ?? 'preview-pass-123',
    avatarBase64: SAMPLE_PNG_GOLD_B64,
    fixedNowMs,
    extraHttpHandlers: opts.extraHttpHandlers,
    extraRpcHandlers: opts.extraRpcHandlers,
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
      fixedNowMs,
      extraHttpHandlers: opts.extraHttpHandlers,
      extraRpcHandlers: opts.extraRpcHandlers,
    });
    controlPlane = await createSeededControlPlane({
      password: opts.cloudPassword ?? 'cloud-preview-pass',
      primaryGateway: primary,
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
    onlineRelayInstanceId: controlPlane.onlineInstanceId,
    username: primary.username,
    password: primary.password,
    cloudEmail: 'preview@hermesflux.test',
    cloudPassword: controlPlane.password,
    sessions: primary.getSessions(),
    resetState: () => {
      primary.resetState();
      secondary.resetState();
      controlPlane.resetState();
    },
    close: async () => {
      await Promise.allSettled([
        primary.close(),
        secondary.close(),
        controlPlane.close(),
      ]);
    },
  };
}
