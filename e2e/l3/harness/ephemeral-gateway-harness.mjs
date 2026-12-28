import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createGatewayCrudController } from './ephemeral-gateway-crud-state.mjs';
import { createEphemeralKanbanController } from './ephemeral-kanban-state.mjs';
import { createValidDeliverablePng } from './wan-shaper-proxy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// Valid distinct 1x1 PNGs in base64 (Red vs Blue) for avatar isolation checks
export const PNG_RED_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
export const PNG_BLUE_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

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
      } catch {
        resolve({});
      }
    });
  });
}

export function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
    srv.on('error', reject);
  });
}

function normTreePath(rawPath) {
  const cleaned = String(rawPath || '').trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!cleaned) return '';
  return cleaned.length > 1 && cleaned.endsWith('/') ? cleaned.slice(0, -1) : cleaned;
}

function indexWorkspaceFiles(workspaceFiles, defaultCwd) {
  const dirs = new Map();
  const contents = new Map();
  const binaries = new Map();

  function addEntry(dirPath, item) {
    const normDir = normTreePath(dirPath);
    if (!dirs.has(normDir)) dirs.set(normDir, []);
    const name = String(item.name || '').trim();
    if (!name) return;
    const itemPath = item.path ? normTreePath(item.path) : `${normDir === '/' ? '' : normDir}/${name}`;
    const isDirectory = Boolean(item.isDirectory || item.is_directory || item.type === 'directory');
    const binaryBuf = Buffer.isBuffer(item.binary) ? item.binary : null;
    const contentStr = typeof item.content === 'string' ? item.content : `Content of ${itemPath}`;
    const size =
      typeof item.size === 'number'
        ? item.size
        : binaryBuf
          ? binaryBuf.length
          : Buffer.byteLength(contentStr, 'utf8');
    dirs.get(normDir).push({ name, path: itemPath, isDirectory, size });
    if (isDirectory) {
      if (!dirs.has(itemPath)) dirs.set(itemPath, []);
      if (Array.isArray(item.children)) {
        for (const child of item.children) {
          addEntry(itemPath, child);
        }
      }
    } else if (binaryBuf) {
      binaries.set(itemPath, binaryBuf);
    } else {
      contents.set(itemPath, contentStr);
    }
  }

  if (workspaceFiles && typeof workspaceFiles === 'object') {
    for (const [dirKey, items] of Object.entries(workspaceFiles)) {
      const normKey = normTreePath(dirKey);
      if (typeof items === 'string') {
        const idx = normKey.lastIndexOf('/');
        const parentDir = idx > 0 ? normKey.slice(0, idx) : '/';
        const fileName = idx >= 0 ? normKey.slice(idx + 1) : normKey;
        if (!dirs.has(parentDir)) dirs.set(parentDir, []);
        addEntry(parentDir, { name: fileName, isDirectory: false, content: items });
        continue;
      }
      if (!dirs.has(normKey)) dirs.set(normKey, []);
      if (Array.isArray(items)) {
        for (const item of items) addEntry(normKey, item);
      }
    }
  } else if (defaultCwd) {
    const normDefault = normTreePath(defaultCwd);
    addEntry(normDefault, {
      name: 'workspace-readme.md',
      isDirectory: false,
      content: `# Workspace (${normDefault})`,
    });
    const pngBuf = createValidDeliverablePng(524_288);
    addEntry(normDefault, {
      name: 'deliverables',
      isDirectory: true,
      children: [
        {
          name: 'e2e-deliverable-512k.png',
          isDirectory: false,
          binary: pngBuf,
          size: pngBuf.length,
        },
      ],
    });
  }
  return { dirs, contents, binaries };
}

/**
 * Protocol-faithful ephemeral Hermes Gateway (HTTP Auth/REST + RFC6455 JSON-RPC 2.0 WebSocket).
 */
export async function createEphemeralGateway(opts = {}) {
  const installId = opts.installId ?? `install_l3_${crypto.randomBytes(4).toString('hex')}`;
  const username = opts.username ?? 'admin';
  const password = opts.password ?? 'l3-pass-123';
  const defaultAvatarB64 = opts.avatarBase64 ?? PNG_RED_B64;
  const gatewayTag = opts.tag ?? 'GW';
  const defaultWorkspaceCwd = opts.defaultWorkspaceCwd ? normTreePath(opts.defaultWorkspaceCwd) : '';
  const extraProfiles = Array.isArray(opts.extraProfiles) ? opts.extraProfiles : [];
  const profileDetails = opts.profileDetails && typeof opts.profileDetails === 'object' ? opts.profileDetails : {};
  const customProjects = Array.isArray(opts.projects) ? opts.projects.map((p) => ({ ...p })) : [];
  const cronJobs = Array.isArray(opts.cronJobs) ? opts.cronJobs.map((j) => ({ ...j })) : [];
  let cronJobSeq = cronJobs.length + 1;
  const blueprints = Array.isArray(opts.blueprints) ? opts.blueprints.map((b) => ({ ...b })) : [];
  const {
    dirs: workspaceDirs,
    contents: workspaceFileContents,
    binaries: workspaceBinaryFiles,
  } = indexWorkspaceFiles(
    opts.workspaceFiles,
    defaultWorkspaceCwd,
  );
  let emptyModels = Boolean(opts.emptyModels);
  let activeModel = opts.initialModel ?? 'gpt-4o-mini';
  let activeProvider = opts.initialProvider ?? 'openai';
  let slowStreamDelayMs = opts.slowStreamDelayMs ?? 0;

  const kanbanController = createEphemeralKanbanController(opts);
  const validCookies = new Set();
  const activeTickets = new Map(); // ticket -> { used: boolean }
  const wsSockets = new Set();
  const wsSenders = new Set();
  const pendingServerRequests = new Map();
  let serverReqSeq = 1;
  const counts = {
    status: 0,
    login: 0,
    wsTicket: 0,
    wsConnect: 0,
    rpcCalls: [],
    rpcDetails: [],
    httpRequests: [],
    reusedTicketRejects: 0,
  };

  const activeSessions = opts.sessions ? opts.sessions.map((s) => ({ ...s })) : [
    {
      id: `${gatewayTag}-sess-1`,
      title: `${gatewayTag} Active Session`,
      botName: 'default',
      profile: 'default',
      ...(defaultWorkspaceCwd ? { cwd: defaultWorkspaceCwd } : {}),
      timestamp: Math.floor(Date.now() / 1000) - 60,
      last_active: new Date(Date.now() - 60_000).toISOString(),
      preview: `Hello from ${gatewayTag}`,
      archived: false,
    },
  ];
  const archivedSessions = opts.archivedSessions ? [...opts.archivedSessions] : [
    {
      id: `${gatewayTag}-done-1`,
      title: `${gatewayTag} Done Task`,
      botName: 'default',
      profile: 'default',
      timestamp: Math.floor(Date.now() / 1000) - 600,
      last_active: new Date(Date.now() - 600_000).toISOString(),
      preview: `Finished in ${gatewayTag}`,
      archived: true,
    },
  ];
  const messagesBySession = new Map([
    [
      activeSessions[0].id,
      [
        { row_id: 1, role: 'user', content: `Initial prompt ${gatewayTag}`, timestamp: Date.now() / 1000 - 120 },
        { row_id: 2, role: 'assistant', content: `Initial reply from ${gatewayTag}`, timestamp: Date.now() / 1000 - 60 },
      ],
    ],
  ]);
  if (opts.messagesBySession && typeof opts.messagesBySession === 'object') {
    const entries = opts.messagesBySession instanceof Map ? opts.messagesBySession.entries() : Object.entries(opts.messagesBySession);
    for (const [sid, rows] of entries) {
      if (Array.isArray(rows)) {
        messagesBySession.set(String(sid), rows.map((r) => ({ ...r })));
      }
    }
  }
  const activeTurnTimers = new Map();
  let promptSubmitHandler = typeof opts.promptSubmitHandler === 'function' ? opts.promptSubmitHandler : null;
  let completePathHook = null;
  let configSetHook = null;
  let completeSlashHook = null;
  let slashExecHook = null;
  let approvalRespondHook = null;
  let customHttpHandler = typeof opts.customHttpHandler === 'function' ? opts.customHttpHandler : null;
  let customRpcHandler = typeof opts.customRpcHandler === 'function' ? opts.customRpcHandler : null;
  const groupPendingActions = new Map();

  function sendJson(res, status, data, extraHeaders = {}) {
    const body = Buffer.from(JSON.stringify(data), 'utf8');
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Content-Length': body.length,
      ...extraHeaders,
    });
    res.end(body);
  }

  const crud = createGatewayCrudController({
    opts,
    gatewayTag,
    installId,
    sendJson,
    readJsonReqBody,
    counts,
    extraProfiles,
    profileDetails,
    customProjects,
    cronJobs,
    activeSessions,
    archivedSessions,
    messagesBySession,
    getActiveModel: () => activeModel,
    setActiveModel: (m) => {
      activeModel = String(m);
    },
    getActiveProvider: () => activeProvider,
    setActiveProvider: (p) => {
      activeProvider = String(p);
    },
    getEmptyModels: () => emptyModels,
    getCompleteSlashHook: () => completeSlashHook,
    getSlashExecHook: () => slashExecHook,
    getApprovalRespondHook: () => approvalRespondHook,
    clearPendingApprovalById: (promptId) => {
      const target = String(promptId || '');
      for (const [reqId, entry] of pendingServerRequests.entries()) {
        if (entry.method !== 'approval') continue;
        const pid = String(entry.params?.prompt_id || entry.params?.request_id || '');
        if (!target || pid === target || reqId === target) {
          if (entry.timer) clearTimeout(entry.timer);
          pendingServerRequests.delete(reqId);
        }
      }
    },
    groupPendingActions,
  });

  function buildModelPayload() {
    return crud.buildModelPayload(urlModelProfile);
  }
  let urlModelProfile = 'default';

  function hasValidCookie(req) {
    const raw = String(req.headers.cookie || '');
    return raw.split(';').some((pair) => validCookies.has(pair.trim()));
  }

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    const p = urlObj.pathname;
    counts.httpRequests.push({ method: req.method || 'GET', path: p });

    if (customHttpHandler) {
      const handled = await customHttpHandler(req, res, urlObj, p, {
        sendJson,
        readJsonReqBody,
        hasValidCookie,
        counts,
        installId,
      });
      if (handled === true) return;
    }

    if (req.method === 'GET' && p === '/api/status') {
      counts.status += 1;
      return sendJson(res, 200, {
        overall: 'ok',
        gateway_running: true,
        auth_required: true,
        install_id: installId,
        version: '0.24.0-l3',
      });
    }

    if (req.method === 'POST' && p === '/auth/password-login') {
      counts.login += 1;
      const body = await readJsonReqBody(req);
      if (String(body.username || '') !== username || String(body.password || '') !== password) {
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }
      const cookiePair = `hermes_session=l3_${crypto.randomBytes(8).toString('hex')}`;
      validCookies.add(cookiePair);
      return sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `${cookiePair}; Path=/; HttpOnly` },
      );
    }

    if (req.method === 'POST' && p === '/api/auth/ws-ticket') {
      counts.wsTicket += 1;
      if (!hasValidCookie(req)) {
        return sendJson(res, 401, { error: 'unauthorized' });
      }
      const ticket = `tkt_${crypto.randomBytes(10).toString('hex')}`;
      activeTickets.set(ticket, { used: false });
      return sendJson(res, 200, { ticket });
    }

    if (req.method === 'GET' && p === '/api/sessions') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const arch = urlObj.searchParams.get('archived');
      if (arch === 'only') {
        return sendJson(res, 200, { sessions: archivedSessions });
      }
      return sendJson(res, 200, { sessions: activeSessions });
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
      return sendJson(res, 200, crud.buildModelPayload(urlObj.searchParams.get('profile') || 'default'));
    }

    if (req.method === 'GET' && p === '/api/config') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, {
        model: emptyModels ? { default: '', provider: '' } : { default: activeModel, provider: activeProvider },
        gateway: { install_id: installId },
      });
    }

    if (
      p.startsWith('/api/providers/') ||
      p === '/api/model/set' ||
      p === '/api/env/reveal' ||
      p.startsWith('/api/learning/') ||
      /^\/api\/cron\/jobs\/[^/]+\/run$/.test(p)
    ) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const handled = await crud.handleHttp(req, res, urlObj, p);
      if (handled !== false) return;
    }

    if (req.method === 'GET' && p === '/api/fs/default-cwd') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const fallbackDir = defaultWorkspaceCwd || Array.from(workspaceDirs.keys())[0] || `/workspace/${gatewayTag}`;
      return sendJson(res, 200, { cwd: fallbackDir });
    }

    if (req.method === 'GET' && (p === '/api/files' || p === '/api/fs/list')) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const rawDir = urlObj.searchParams.get('path') || '';
      const fallbackDir = defaultWorkspaceCwd || Array.from(workspaceDirs.keys())[0] || '';
      const resolvedDir = normTreePath(rawDir === '.' || !rawDir ? fallbackDir : rawDir);
      const entries = workspaceDirs.get(resolvedDir);
      if (!entries) {
        return sendJson(res, 404, { error: `Directory not found: ${resolvedDir}` });
      }
      return sendJson(res, 200, { path: resolvedDir, entries });
    }

    if (req.method === 'GET' && p === '/api/fs/read-text') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const filePath = normTreePath(urlObj.searchParams.get('path') || '');
      if (workspaceBinaryFiles.has(filePath)) {
        const bin = workspaceBinaryFiles.get(filePath);
        return sendJson(res, 200, {
          text: '',
          byteSize: bin.length,
          binary: true,
          truncated: false,
        });
      }
      if (!workspaceFileContents.has(filePath)) {
        return sendJson(res, 404, { error: `File not found: ${filePath}` });
      }
      const text = workspaceFileContents.get(filePath) || '';
      return sendJson(res, 200, {
        text,
        byteSize: Buffer.byteLength(text, 'utf8'),
        binary: false,
        truncated: false,
      });
    }

    if (req.method === 'GET' && p === '/api/files/read') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const filePath = normTreePath(urlObj.searchParams.get('path') || '');
      if (!workspaceFileContents.has(filePath)) {
        return sendJson(res, 404, { error: `File not found: ${filePath}` });
      }
      const text = workspaceFileContents.get(filePath) || '';
      return sendJson(res, 200, {
        data_url: `data:text/plain;base64,${Buffer.from(text, 'utf8').toString('base64')}`,
        size: Buffer.byteLength(text, 'utf8'),
      });
    }

    if (req.method === 'GET' && (p === '/api/fs/download' || p === '/api/files/download')) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const rawPath = normTreePath(urlObj.searchParams.get('path') || '');
      let binPayload = workspaceBinaryFiles.get(rawPath);
      if (!binPayload && workspaceFileContents.has(rawPath)) {
        binPayload = Buffer.from(workspaceFileContents.get(rawPath) || '', 'utf8');
      }
      if (!binPayload) {
        return sendJson(res, 404, { error: `File not found: ${rawPath}` });
      }
      const ext = path.posix.extname(rawPath).toLowerCase();
      const MIME_MAP = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.svg': 'image/svg+xml',
        '.mp4': 'video/mp4',
        '.html': 'text/html; charset=utf-8',
        '.htm': 'text/html; charset=utf-8',
        '.md': 'text/markdown; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.txt': 'text/plain; charset=utf-8',
      };
      const mime = MIME_MAP[ext] ?? 'application/octet-stream';
      const rangeHeader = String(req.headers.range || '');
      const m = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader);
      if (m) {
        const start = Math.min(binPayload.length, Number(m[1]));
        const end = m[2] ? Math.min(binPayload.length - 1, Number(m[2])) : binPayload.length - 1;
        const slice = end >= start ? binPayload.subarray(start, end + 1) : Buffer.alloc(0);
        res.writeHead(206, {
          'Content-Type': mime,
          'Content-Length': slice.length,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${start + slice.length - 1}/${binPayload.length}`,
        });
        return res.end(slice);
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': binPayload.length,
        'Accept-Ranges': 'bytes',
      });
      return res.end(binPayload);
    }

    if (req.method === 'GET' && p === '/api/cron/blueprints') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, { blueprints });
    }

    if (req.method === 'GET' && p === '/api/cron/delivery-targets') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, { targets: [{ id: 'local', name: 'Local' }, { id: 'origin', name: 'Origin' }] });
    }

    if (req.method === 'GET' && /^\/api\/cron\/jobs\/[^/]+\/runs$/.test(p)) {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      const id = decodeURIComponent(p.split('/')[4]);
      if (!cronJobs.some(job => job.job_id === id)) return sendJson(res, 404, { error: 'unknown job' });
      return sendJson(res, 200, { runs: opts.cronRuns?.[id] ?? [] });
    }

    if (req.method === 'GET' && p === '/api/cron/jobs') {
      if (!hasValidCookie(req)) return sendJson(res, 401, { error: 'unauthorized' });
      return sendJson(res, 200, { jobs: cronJobs, running: true });
    }

    if (await kanbanController.handle(req, res, urlObj, { sendJson, readJsonReqBody, hasValidCookie })) {
      return;
    }

    return sendJson(res, 404, { error: 'not found' });
  });

  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {
      wsSockets.delete(socket);
    });
    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
    if (urlObj.pathname !== '/api/ws') {
      socket.destroy();
      return;
    }
    const ticket = urlObj.searchParams.get('ticket') || '';
    const ticketState = activeTickets.get(ticket);
    if (!ticketState || ticketState.used) {
      counts.reusedTicketRejects += 1;
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    ticketState.used = true;
    counts.wsConnect += 1;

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
    wsSenders.add(sendRpc);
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
        } catch {
          continue;
        }
        if (typeof rpc.method !== 'string' || !rpc.method) {
          if (rpc.id !== undefined && pendingServerRequests.has(String(rpc.id))) {
            const waiter = pendingServerRequests.get(String(rpc.id));
            pendingServerRequests.delete(String(rpc.id));
            waiter.resolve({ id: rpc.id, result: rpc.result, error: rpc.error });
          }
          continue;
        }
        const { id, method, params = {} } = rpc;
        counts.rpcCalls.push(method);
        counts.rpcDetails.push({ method, params });
        const replyOk = (result) => sendRpc({ jsonrpc: '2.0', id, result });
        const replyError = (code, message) => sendRpc({ jsonrpc: '2.0', id, error: { code, message } });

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
                  display_name: `${gatewayTag} Default`,
                  description: `${gatewayTag} primary assistant`,
                  is_default: true,
                  model: emptyModels ? '' : activeModel,
                  has_avatar: true,
                },
                ...extraProfiles.map((p) => ({
                  name: p.name,
                  display_name: p.display_name || p.name,
                  description: p.description || `${gatewayTag} ${p.name}`,
                  is_default: false,
                  model: emptyModels ? '' : (p.model || activeModel),
                  has_avatar: Boolean(p.avatarBase64),
                })),
              ],
            });
            break;
          case 'profiles.get_asset': {
            const profName = String(params.name || 'default');
            const customProf = extraProfiles.find((p) => p.name === profName);
            const b64 = customProf?.avatarBase64 || defaultAvatarB64;
            replyOk({
              found: true,
              mime: 'image/png',
              size: Buffer.from(b64, 'base64').length,
              data: b64,
            });
            break;
          }
          case 'profiles.describe': {
            const profName = String(params.name || params.profile || 'default');
            const detailOverride = profileDetails[profName] || {};
            const extraMatch = extraProfiles.find((p) => p.name === profName);
            replyOk({
              name: profName,
              description: detailOverride.description || extraMatch?.description || `${gatewayTag} ${profName} description`,
              soul: detailOverride.soul || `# ${gatewayTag} SOUL (${profName})\nSpecialized instructions for ${gatewayTag}.`,
              model: {
                provider: detailOverride.provider || activeProvider,
                default: emptyModels ? '' : (detailOverride.model || extraMatch?.model || activeModel),
              },
              skills: detailOverride.skills || [
                { name: `${gatewayTag.toLowerCase()}-skill`, enabled: true },
              ],
              toolsets: detailOverride.toolsets || [
                { name: 'terminal', label: 'Terminal', enabled: true, tool_count: 2 },
              ],
              mcp_servers: detailOverride.mcpServers || [
                { name: `${gatewayTag.toLowerCase()}-mcp`, enabled: true, transport: 'stdio', tool_count: 1 },
              ],
            });
            break;
          }
          case 'mcp.servers.status': {
            const profName = String(params.profile || 'default');
            const detailOverride = profileDetails[profName] || {};
            const servers = Array.isArray(detailOverride.mcpServers)
              ? detailOverride.mcpServers.map((s) => ({
                  name: s.name,
                  connected: true,
                  transport: s.transport || 'stdio',
                  tools: s.tool_count ?? 1,
                }))
              : [{ name: `${gatewayTag.toLowerCase()}-mcp`, connected: true, transport: 'stdio', tools: 1 }];
            replyOk({ servers });
            break;
          }
          case 'complete.path': {
            if (completePathHook) {
              Promise.resolve(completePathHook(params, replyOk, replyError)).catch((err) =>
                replyError(-32000, String(err?.message || err)),
              );
              break;
            }
            const dir = normTreePath(String(params.cwd || defaultWorkspaceCwd || ''));
            const word = String(params.word || '').trim().toLowerCase();
            const prefix = dir ? `${dir}/` : '';
            const allFilePaths = Array.from(workspaceFileContents.keys())
              .filter((fp) => !dir || fp.startsWith(prefix))
              .map((fp) => (prefix && fp.startsWith(prefix) ? fp.slice(prefix.length) : fp));
            const fallbackPaths = (workspaceDirs.get(dir) || []).map((e) => e.path);
            const candidates = allFilePaths.length > 0 ? allFilePaths : fallbackPaths;
            const filtered = word
              ? candidates.filter((p) => p.toLowerCase().includes(word))
              : candidates;
            replyOk({ items: filtered.map((p) => ({ text: p, meta: dir || '' })) });
            break;
          }
          case 'session.list': {
            const reqProfile = typeof params.profile === 'string' ? params.profile.trim() : '';
            const filtered = reqProfile
              ? activeSessions.filter((s) => (s.profile || s.botName || 'default') === reqProfile)
              : activeSessions;
            replyOk({ sessions: filtered });
            break;
          }
          case 'session.create': {
            const newId = `${gatewayTag}-sess-${activeSessions.length + 1}`;
            const resolvedCwd = params.cwd ? normTreePath(params.cwd) : defaultWorkspaceCwd;
            const created = {
              id: newId,
              title: params.title || 'New Chat',
              botName: params.profile || 'default',
              profile: params.profile || 'default',
              ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
              timestamp: Math.floor(Date.now() / 1000),
              last_active: new Date().toISOString(),
              preview: '',
              archived: false,
            };
            activeSessions.unshift(created);
            messagesBySession.set(newId, []);
            replyOk({ session_id: newId, session: created });
            break;
          }
          case 'session.resume': {
            const sid = String(params.session_id || activeSessions[0].id);
            const msgs = messagesBySession.get(sid) || [];
            const pendingAprs = Array.from(pendingServerRequests.values()).filter(
              (entry) => entry.method === 'approval' && entry.params?.session_id === sid,
            );
            const pendingApr = pendingAprs[pendingAprs.length - 1];
            replyOk({
              session_id: sid,
              stored_session_id: sid,
              resumed: true,
              running: Boolean(pendingApr),
              info: { desktop_protocol: 'hermes-gateway-v1' },
              prompts: pendingAprs.map((entry) => ({
                prompt_id: String(entry.params?.prompt_id || entry.params?.request_id || ''),
                kind: 'approval',
                command: String(entry.params?.command || ''),
                description: String(entry.params?.description || ''),
                choices: Array.isArray(entry.params?.choices)
                  ? entry.params.choices
                  : ['once', 'session', 'always', 'deny'],
                execution_generation: Number(entry.params?.execution_generation ?? 1),
              })),
              ...(pendingApr ? { pending_approval: pendingApr.params } : {}),
              message_count: msgs.length,
              messages: params.omit_messages ? [] : msgs,
            });
            break;
          }
          case 'session.events.since':
            replyOk({ events: [], latest_seq: 0 });
            break;
          case 'model.options': {
            const prof = typeof params.profile === 'string' && params.profile.trim() ? params.profile.trim() : 'default';
            if (Array.isArray(opts.failProfileOptions) && opts.failProfileOptions.includes(prof) && params.explicit_only) {
              replyError(-32000, `Profile options unavailable for ${prof}`);
              break;
            }
            replyOk(crud.buildModelPayload(prof));
            break;
          }
          case 'config.get':
            replyOk({
              model: emptyModels ? { default: '', provider: '' } : { default: activeModel, provider: activeProvider },
              gateway: { install_id: installId },
            });
            break;
          case 'config.set':
            if (configSetHook) {
              const handled = configSetHook(params, replyOk, replyError, {
                setActiveModel: (m) => { activeModel = String(m); },
                setActiveProvider: (p) => { activeProvider = String(p); },
              });
              if (handled) break;
            }
            if (params.model) activeModel = String(params.model);
            if (params.provider) activeProvider = String(params.provider);
            if (params.key === 'model' && params.value) activeModel = String(params.value);
            replyOk({ ok: true });
            break;
          case 'projects.list':
            replyOk({
              projects: customProjects.map((proj) => ({
                id: proj.id,
                projectId: proj.id,
                name: proj.name,
                slug: proj.slug || proj.id,
                path: proj.path,
                primary_path: proj.primary_path || proj.path,
                folders: [{ path: proj.primary_path || proj.path }],
                archived: Boolean(proj.archived),
                ...(proj.boardSlug ? { board_slug: proj.boardSlug } : {}),
              })),
              active_id: customProjects[0]?.id ?? null,
            });
            break;
          case 'cron.manage': {
            const action = String(params.action || 'list');
            if (action === 'list') {
              const reqProfile = typeof params.profile === 'string' ? params.profile.trim() : '';
              const list = reqProfile
                ? cronJobs.filter((j) => (j.profile || 'default') === reqProfile)
                : cronJobs;
              replyOk({ success: true, gateway_running: true, jobs: list });
              break;
            }
            if (action === 'add') {
              const jobId = `${gatewayTag}-cron-${cronJobSeq++}`;
              const createdJob = {
                job_id: jobId,
                name: String(params.name || jobId),
                profile: String(params.profile || 'default'),
                schedule: String(params.schedule || '0 9 * * *'),
                prompt: String(params.prompt || ''),
                enabled: true,
                state: 'active',
                deliver: params.deliver ? String(params.deliver) : 'origin',
                ...(params.repeat ? { repeat: params.repeat } : {}),
                continuity: Boolean(params.continuity),
                next_run_at: new Date(Date.now() + 3600_000).toISOString(),
              };
              cronJobs.push(createdJob);
              replyOk({ success: true, job: createdJob });
              break;
            }
            if (action === 'pause' || action === 'resume') {
              const targetKey = String(params.name || params.job_id || '');
              const job = cronJobs.find((j) => j.job_id === targetKey || j.name === targetKey);
              if (!job) {
                replyOk({ success: false, error: `Cron job not found: ${targetKey}` });
                break;
              }
              job.enabled = action === 'resume';
              job.state = action === 'resume' ? 'active' : 'paused';
              job.paused_at = action === 'pause' ? new Date().toISOString() : null;
              replyOk({ success: true, job });
              break;
            }
            if (action === 'remove') {
              const targetKey = String(params.name || params.job_id || '');
              const idx = cronJobs.findIndex((j) => j.job_id === targetKey || j.name === targetKey);
              if (idx >= 0) cronJobs.splice(idx, 1);
              replyOk({ success: true });
              break;
            }
            replyOk({ success: true });
            break;
          }
          case 'prompt.submit': {
            const sid = String(params.session_id || activeSessions[0].id);
            const promptText = String(params.text || '');
            const existing = messagesBySession.get(sid) || [];
            const userRowId = existing.length + 1;
            const asstRowId = existing.length + 2;
            const turnId = `turn_${Date.now()}`;
            const customOutcome = promptSubmitHandler ? promptSubmitHandler({ sessionId: sid, promptText, params }) : null;
            const finalReply =
              typeof customOutcome === 'string'
                ? customOutcome
                : typeof customOutcome?.content === 'string'
                  ? customOutcome.content
                  : `L3 Echo [${gatewayTag}]: ${promptText}`;
            const customToolCalls = Array.isArray(customOutcome?.toolCalls) ? customOutcome.toolCalls : undefined;
            existing.push({ row_id: userRowId, role: 'user', content: promptText, timestamp: Date.now() / 1000 });
            messagesBySession.set(sid, existing);
            replyOk({ status: 'streaming', session_id: sid, user_row_id: userRowId });

            const delay = promptText.includes('[SLOW]') ? Math.max(slowStreamDelayMs, 2500) : 20;
            sendNotification('event', {
              session_id: sid,
              type: 'message.start',
              payload: { turn_id: turnId },
            });
            sendNotification('event', {
              session_id: sid,
              type: 'message.delta',
              payload: { turn_id: turnId, text: finalReply.slice(0, Math.min(24, finalReply.length)), segment: 0, offset: 0 },
            });
            const timer = setTimeout(() => {
              activeTurnTimers.delete(sid);
              existing.push({
                row_id: asstRowId,
                role: 'assistant',
                content: finalReply,
                ...(customToolCalls ? { tool_calls: customToolCalls } : {}),
                timestamp: Date.now() / 1000,
              });
              sendNotification('event', {
                session_id: sid,
                type: 'message.complete',
                payload: {
                  turn_id: turnId,
                  text: finalReply,
                  ...(customToolCalls ? { tool_calls: customToolCalls } : {}),
                  status: 'complete',
                  persisted_turn: {
                    user_row_id: userRowId,
                    final_assistant_row_id: asstRowId,
                    row_ids: [userRowId, asstRowId],
                  },
                },
              });
            }, delay);
            activeTurnTimers.set(sid, { timer, turnId, partial: 'L3 Echo [interrupted]' });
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
                payload: {
                  turn_id: pending.turnId,
                  text: pending.partial,
                  status: 'interrupted',
                },
              });
            }
            replyOk({ status: 'interrupted', interrupted: true });
            break;
          }
          default:
            if (customRpcHandler && customRpcHandler(method, params, replyOk, replyError) === true) break;
            if (crud.handleRpc(method, params, replyOk, replyError)) break;
            replyOk({});
            break;
        }
      }
    });

    socket.on('close', () => {
      wsSockets.delete(socket);
      wsSenders.delete(sendRpc);
    });
  });

  server.on('connection', (sock) => {
    sock.on('error', () => {});
  });
  server.on('clientError', (_err, socket) => {
    socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    port,
    installId,
    username,
    password,
    defaultWorkspaceCwd,
    getRequestCounts: () => ({
      ...counts,
      rpcCalls: [...counts.rpcCalls],
      rpcDetails: [...counts.rpcDetails],
      httpRequests: [...counts.httpRequests],
    }),
    resetRequestCounts: () => {
      counts.status = 0;
      counts.login = 0;
      counts.wsTicket = 0;
      counts.wsConnect = 0;
      counts.rpcCalls.length = 0;
      counts.rpcDetails.length = 0;
      counts.httpRequests.length = 0;
    },
    setEmptyModels: (flag) => {
      emptyModels = Boolean(flag);
    },
    kanban: kanbanController,
    setSlowStreamDelayMs: (ms) => {
      slowStreamDelayMs = ms;
    },
    setCompleteSlashHook: (fn) => {
      completeSlashHook = fn || null;
    },
    setCompletePathHook: (fn) => {
      completePathHook = fn || null;
    },
    setSlashExecHook: (fn) => {
      slashExecHook = fn || null;
    },
    setApprovalRespondHook: (fn) => {
      approvalRespondHook = fn || null;
    },
    setConfigSetHook: (fn) => {
      configSetHook = fn || null;
    },
    seedSessionMessages: (sessionId, rows) => {
      messagesBySession.set(
        String(sessionId),
        Array.isArray(rows) ? rows.map((r) => ({ ...r })) : [],
      );
    },
    setPromptSubmitHandler: (fn) => {
      promptSubmitHandler = typeof fn === 'function' ? fn : null;
    },
    setCustomHttpHandler: (fn) => {
      customHttpHandler = typeof fn === 'function' ? fn : null;
    },
    setCustomRpcHandler: (fn) => {
      customRpcHandler = typeof fn === 'function' ? fn : null;
    },
    setGroupPendingActions: (roomId, actions) => {
      groupPendingActions.set(String(roomId), Array.isArray(actions) ? actions.map((a) => ({ ...a })) : []);
    },
    sendServerRequestWithId: (reqId, method, params = {}) => {
      const sender = Array.from(wsSenders).pop();
      if (!sender) {
        return Promise.reject(new Error('No active WS client connected'));
      }
      const id = String(reqId);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingServerRequests.delete(id);
          reject(new Error(`Server request timeout waiting for client response: ${method}`));
        }, 15_000);
        pendingServerRequests.set(id, {
          method,
          params,
          timer,
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
        });
        sender({ jsonrpc: '2.0', id, method, params });
      });
    },
    dropAllSockets: () => {
      for (const s of wsSockets) {
        try {
          s.destroy();
        } catch {}
      }
      wsSockets.clear();
      wsSenders.clear();
    },
    sendServerRequest: (method, params = {}) => {
      const sender = Array.from(wsSenders).pop();
      if (!sender) {
        return Promise.reject(new Error('No active WS client connected'));
      }
      const reqId = `srv_req_${serverReqSeq++}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingServerRequests.delete(reqId);
          reject(new Error(`Server request timeout waiting for client response: ${method}`));
        }, 15_000);
        pendingServerRequests.set(reqId, {
          method,
          params,
          timer,
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
        });
        sender({ jsonrpc: '2.0', id: reqId, method, params });
      });
    },
    sendEvent: (sessionId, type, payload = {}) => {
      if (type === 'turn.cancelled') {
        for (const [k, entry] of pendingServerRequests.entries()) {
          if (entry.params?.session_id === sessionId) {
            if (entry.timer) clearTimeout(entry.timer);
            pendingServerRequests.delete(k);
          }
        }
      } else if (type === 'approval.cancelled') {
        const reqIds = Array.isArray(payload?.request_ids) ? new Set(payload.request_ids.map(String)) : null;
        for (const [k, entry] of pendingServerRequests.entries()) {
          if (entry.method !== 'approval') continue;
          const pid = String(entry.params?.prompt_id || entry.params?.request_id || '');
          if (entry.params?.session_id === sessionId && (!reqIds || reqIds.has(pid) || reqIds.has(k))) {
            if (entry.timer) clearTimeout(entry.timer);
            pendingServerRequests.delete(k);
          }
        }
      } else if (type === 'request.cancel' && payload?.id !== undefined) {
        const key = String(payload.id);
        const entry = pendingServerRequests.get(key);
        if (entry?.timer) clearTimeout(entry.timer);
        pendingServerRequests.delete(key);
      }
      for (const sender of wsSenders) {
        sender({
          jsonrpc: '2.0',
          method: 'event',
          params: { session_id: sessionId, type, payload },
        });
      }
    },
    getCrudState: () => crud.getState(),
    close: async () => {
      for (const p of activeTurnTimers.values()) clearTimeout(p.timer);
      activeTurnTimers.clear();
      for (const entry of pendingServerRequests.values()) {
        if (entry.timer) clearTimeout(entry.timer);
      }
      pendingServerRequests.clear();
      for (const s of wsSockets) {
        try {
          s.destroy();
        } catch {}
      }
      wsSockets.clear();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}

/**
 * Lightweight local Cloud Control Plane server for L3 Cloud onboarding & sync UI flows.
 */
export async function createEphemeralCloudPlane(opts = {}) {
  const password = opts.password ?? 'cloud-l3-pass';
  const users = new Map();
  const sessions = new Map();
  const instances = new Map();
  const preAuthKeys = [];
  const telemetryRequests = [];
  let telemetryStatus = 202;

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
      const body = await readJsonReqBody(req);
      telemetryRequests.push({
        headers: { ...req.headers },
        body,
        ts: Date.now(),
      });
      const out = Buffer.from(JSON.stringify({ ok: telemetryStatus < 400 }), 'utf8');
      res.writeHead(telemetryStatus, {
        'Content-Type': 'application/json',
        'Content-Length': out.length,
        'Access-Control-Allow-Origin': '*',
      });
      res.end(out);
      return;
    }

    const send = (status, data) => {
      const body = Buffer.from(JSON.stringify(data), 'utf8');
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length });
      res.end(body);
    };

    if (req.method === 'POST' && p === '/v1/auth/login') {
      const body = await readJsonReqBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || String(body.password || '') !== password) {
        return send(401, { error: 'INVALID_CREDENTIALS' });
      }
      const uid = `usr_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 10)}`;
      users.set(uid, { userId: uid, email, role: 'user', planId: 'pro' });
      const tok = `tok_${crypto.randomBytes(12).toString('hex')}`;
      sessions.set(tok, uid);
      return send(200, { ok: true, sessionToken: tok, user: users.get(uid) });
    }

    if (req.method === 'POST' && p === '/v1/auth/otp/request') {
      const body = await readJsonReqBody(req);
      return send(200, { ok: true, email: body.email, expiresInSec: 300 });
    }

    if (req.method === 'POST' && p === '/v1/auth/otp/verify') {
      const body = await readJsonReqBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (String(body.code || '') !== '123456') {
        return send(401, { error: 'INVALID_OTP' });
      }
      const uid = `usr_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 10)}`;
      users.set(uid, { userId: uid, email, role: 'user', planId: 'pro' });
      const tok = `tok_${crypto.randomBytes(12).toString('hex')}`;
      sessions.set(tok, uid);
      return send(200, { ok: true, sessionToken: tok, user: users.get(uid) });
    }

    if (req.method === 'POST' && p === '/v1/auth/logout') {
      if (token) sessions.delete(token);
      return send(200, { ok: true });
    }

    if (req.method === 'GET' && p === '/v1/me') {
      if (!userId) return send(401, { error: 'UNAUTHORIZED' });
      const user = users.get(userId);
      const userInstances = [...instances.values()].filter((x) => x.userId === userId);
      return send(200, {
        ok: true,
        user,
        quotaPolicy: { policy_id: 'pro', max_monthly_bytes: 10 * 1024 * 1024 * 1024 },
        usage: { bytesTransferred: 0 },
        instances: userInstances,
        devices: [],
      });
    }

    if (req.method === 'POST' && p === '/v1/auth/pre-auth-keys') {
      if (!userId) return send(401, { error: 'UNAUTHORIZED' });
      const preAuthKey = `hf_pre_l3_${crypto.randomBytes(8).toString('hex')}`;
      preAuthKeys.push(preAuthKey);
      return send(200, { ok: true, preAuthKey, expiresAtMs: Date.now() + 900_000 });
    }

    if (req.method === 'POST' && p === '/v1/me/instances/direct') {
      if (!userId) return send(401, { error: 'UNAUTHORIZED' });
      const body = await readJsonReqBody(req);
      const installId = String(body.installId || body.install_id || 'inst_direct');
      const instanceId = `inst_${crypto.createHash('sha256').update(`${userId}:${installId}`).digest('hex').slice(0, 12)}`;
      const rec = {
        instanceId,
        userId,
        installId,
        hostname: body.hostname || installId,
        displayName: body.displayName || null,
        online: false,
        hasRelay: false,
        endpoints: Array.isArray(body.endpoints) ? body.endpoints : [],
        routePolicy: body.routePolicy || 'auto',
      };
      instances.set(instanceId, rec);
      return send(200, { ok: true, ...rec });
    }

    const routesMatch = p.match(/^\/v1\/me\/instances\/([^/]+)\/routes$/);
    if (req.method === 'PUT' && routesMatch) {
      if (!userId) return send(401, { error: 'UNAUTHORIZED' });
      const instId = decodeURIComponent(routesMatch[1]);
      const body = await readJsonReqBody(req);
      const existing = instances.get(instId);
      if (existing && existing.userId === userId) {
        if (Array.isArray(body.endpoints)) existing.endpoints = body.endpoints;
        if (typeof body.routePolicy === 'string') existing.routePolicy = body.routePolicy;
      }
      return send(200, { ok: true });
    }

    return send(404, { error: 'NOT_FOUND' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    password,
    seedInstance: (rec) => {
      const email = String(rec.email || '').trim().toLowerCase();
      const uid =
        rec.userId ||
        (email
          ? `usr_${crypto.createHash('sha256').update(email).digest('hex').slice(0, 10)}`
          : '*');
      const { email: _ignoredEmail, ...rest } = rec;
      const saved = {
        instanceId: rest.instanceId || `inst_${crypto.randomBytes(6).toString('hex')}`,
        hostname: rest.hostname || rest.instanceId || 'cloud-host',
        displayName: rest.displayName ?? null,
        gwPubKeyHex: rest.gwPubKeyHex ?? '',
        hasRelay: typeof rest.hasRelay === 'boolean' ? rest.hasRelay : Boolean(rest.gwPubKeyHex),
        endpoints: Array.isArray(rest.endpoints) ? rest.endpoints : [],
        routePolicy: rest.routePolicy || 'auto',
        activePopId: rest.activePopId ?? null,
        activePopRegion: rest.activePopRegion ?? null,
        activePopHealthy: Boolean(rest.activePopHealthy ?? rest.online),
        online: Boolean(rest.online),
        deviceCount: typeof rest.deviceCount === 'number' ? rest.deviceCount : 0,
        ...rest,
        userId: uid,
      };
      instances.set(saved.instanceId, saved);
      return saved;
    },
    getTelemetryRequests: () => [...telemetryRequests],
    clearTelemetryRequests: () => {
      telemetryRequests.length = 0;
    },
    setTelemetryStatus: (code) => {
      telemetryStatus = code;
    },
    close: () => {
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}

/**
 * Spawns built `scripts/start-browser-live.mjs` on an ephemeral port with L3 env isolation.
 */
export async function startEphemeralBrowserLive({
  controlPlaneUrl = '',
  suppressTelemetryPrompt = true,
} = {}) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'scripts', 'start-browser-live.mjs')], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PORT: String(port),
      FLUX_NO_OPEN_BROWSER: '1',
      FLUX_GATEWAY_URL: '',
      FLUX_E2E_SUPPRESS_TELEMETRY_PROMPT: suppressTelemetryPrompt ? '1' : '0',
      ...(controlPlaneUrl ? { FLUX_RELAY_CONTROL_PLANE_URL: controlPlaneUrl } : {}),
    },
  });

  let stderrBuf = '';
  child.stderr.on('data', (d) => {
    const s = d.toString('utf8');
    stderrBuf += s;
    if (process.env.DEBUG_L3_LIVE === '1') process.stderr.write(`[browser-live stderr] ${s}`);
  });
  if (process.env.DEBUG_L3_LIVE === '1') {
    child.stdout.on('data', (d) => process.stdout.write(`[browser-live stdout] ${d.toString('utf8')}`));
    child.on('exit', (code, sig) => console.error(`[browser-live EXIT] code=${code} sig=${sig}`));
  }

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`start-browser-live exited early (${child.exitCode}): ${stderrBuf}`);
    }
    try {
      const res = await fetch(baseUrl);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!ready) {
    try { child.kill('SIGKILL'); } catch {}
    throw new Error(`start-browser-live timed out waiting for HTTP 200 on ${baseUrl}: ${stderrBuf}`);
  }

  return {
    baseUrl,
    port,
    close: async () => {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
          resolve(undefined);
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve(undefined);
        });
      });
    },
  };
}
