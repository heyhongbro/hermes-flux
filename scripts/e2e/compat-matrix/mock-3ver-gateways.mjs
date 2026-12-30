/**
 * Deterministic 3-version loopback mock Hermes gateways (v0.22.5 / v1.0.7 / v1.1.2)
 * and injectable mock proxy + hit-counting upstream for offline CI tests.
 * (scripts/e2e/compat-matrix/mock-3ver-gateways.mjs)
 */

import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const ALLOWED_STREAM_EXTS = new Set(['.wav', '.mp3', '.ogg', '.png', '.jpg', '.jpeg', '.webp', '.pdf', '.txt']);

function normalizePosix(p) {
  const norm = path.posix.normalize(String(p || '').replace(/\\/g, '/'));
  return norm.startsWith('/') ? norm : `/${norm}`;
}

function encodeWsTextFrame(text) {
  const payload = Buffer.from(String(text), 'utf8');
  const len = payload.length;
  let header;
  if (len < 126) header = Buffer.from([0x81, len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, payload]);
}

function encodeWsCloseFrame(code = 1000) {
  const buf = Buffer.alloc(4);
  buf[0] = 0x88; buf[1] = 2; buf.writeUInt16BE(code, 2);
  return buf;
}

function decodeWsClientFrames(chunk, state) {
  state.buf = Buffer.concat([state.buf, chunk]);
  const messages = [];
  while (state.buf.length >= 2) {
    const opcode = state.buf[0] & 0x0f;
    const masked = (state.buf[1] & 0x80) !== 0;
    let payloadLen = state.buf[1] & 0x7f;
    let offset = 2;
    if (payloadLen === 126) { if (state.buf.length < 4) break; payloadLen = state.buf.readUInt16BE(2); offset = 4; }
    else if (payloadLen === 127) { if (state.buf.length < 10) break; payloadLen = Number(state.buf.readBigUInt64BE(2)); offset = 10; }
    const frameEnd = offset + (masked ? 4 : 0) + payloadLen;
    if (state.buf.length < frameEnd) break;
    const mask = masked ? state.buf.subarray(offset, offset + 4) : null;
    const raw = Buffer.from(state.buf.subarray(offset + (masked ? 4 : 0), frameEnd));
    if (mask) for (let i = 0; i < raw.length; i += 1) raw[i] ^= mask[i & 3];
    state.buf = state.buf.subarray(frameEnd);
    if (opcode === 0x08) messages.push({ type: 'close' });
    else if (opcode === 0x01) messages.push({ type: 'text', data: raw.toString('utf8') });
  }
  return messages;
}

function readBodyBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = (await readBodyBuffer(req)).toString('utf8').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); }
  // gate-degrade: invalid JSON body yields null for caller 400/422 validation
  catch { return null; }
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(body)), ...extraHeaders });
  res.end(body);
}

function buildStatusPayload(version, installId, authed) {
  const base11 = {
    auth_flows: ['password'], auth_provider_issuers: {}, auth_providers: ['basic'], auth_required: true,
    bound_host: '127.0.0.1', components: {}, gateway_running: true, gateway_state: 'running',
    overall: 'healthy', release_date: '2026-12-28', version: version.replace(/^v/, ''),
  };
  if (version === 'v0.22.5') {
    const legacy = { ...base11, install_id: installId, mode: 'serve', profile: 'default' };
    for (let i = Object.keys(legacy).length; i < 31; i += 1) legacy[`legacy_k_${i}`] = true;
    return legacy;
  }
  if (!authed) return version === 'v1.1.2' ? { ...base11, peer_access: 0 } : base11;
  const authedObj = {
    ...base11, peer_access: 0, install_id: installId, fs_rename: true,
    config_unset: ['personalities', 'agent.personalities'], ...(version === 'v1.1.2' ? { profile_import: true } : {}),
  };
  const targetKeys = version === 'v1.1.2' ? 42 : 41;
  for (let i = Object.keys(authedObj).length; i < targetKeys; i += 1) authedObj[`ext_k_${i}`] = true;
  return authedObj;
}

function buildReadyPayload(version) {
  const v0225 = { change_events: true, heartbeat: true, replay_epoch: `epoch-${version}`, skin: 'default' };
  if (version === 'v0.22.5') return v0225;
  const v107 = { ...v0225, profile_skins: true, reply_surface: true, resumed_handshake: true, session_authority: true, skin_etag: 'etag-107', skin_profile: 'default' };
  return version === 'v1.0.7' ? v107 : { ...v107, hud_origin: true, replay_paging: true };
}

function parseMultipartFile(bodyBuf, contentType) {
  const match = /boundary=([^;\s"]+|"[^"]+")/i.exec(contentType || '');
  if (!match) return null;
  const boundary = match[1].replace(/^"|"$/g, '');
  const delim = Buffer.from(`--${boundary}`);
  const start = bodyBuf.indexOf(delim);
  if (start === -1) return null;
  const headerStart = start + delim.length + 2;
  const headerEnd = bodyBuf.indexOf(Buffer.from('\r\n\r\n'), headerStart);
  if (headerEnd === -1) return null;
  const headerText = bodyBuf.subarray(headerStart, headerEnd).toString('utf8');
  const dataStart = headerEnd + 4;
  const nextBoundary = bodyBuf.indexOf(Buffer.from(`\r\n--${boundary}`), dataStart);
  if (nextBoundary === -1) return null;
  return {
    fieldName: /name="([^"]+)"/i.exec(headerText)?.[1] || '',
    filename: /filename="([^"]+)"/i.exec(headerText)?.[1] || '',
    data: Buffer.from(bodyBuf.subarray(dataStart, nextBoundary)),
  };
}

export async function startMock3VerGateway(version, { readyEnvelope = 'event', cronListFormat = 'object', failFileDelete = false, silentKeepUploadedFile = false, failFsStatStatus = 0, failFsListStatus = 0, hangFsList = false, untypedScriptStat = false, failModelOptionsDetail = null, seedCollisionSentinels = false } = {}) {
  const installId = `inst-mock-${version.replace(/\./g, '-')}-01`;
  const username = 'admin';
  const password = `compat-pass-${version}`;
  const validCookie = `hermes_sess_${version.replace(/\./g, '')}`;
  const tickets = new Set();
  const learningNodes = new Map([
    ['memory:memory:0:unrelated-first', { id: 'memory:memory:0:unrelated-first', content: 'do not delete' }],
    ...(seedCollisionSentinels ? [['compat-unknown-node-id', { id: 'compat-unknown-node-id', content: 'unrelated sentinel' }]] : []),
    ['memory:memory:1:compat-desktop', { id: 'memory:memory:1:compat-desktop', content: 'desktop note' }],
    ['memory:memory:1:compat-mobile', { id: 'memory:memory:1:compat-mobile', content: 'mobile note' }],
  ]);
  const cronJobs = new Map();
  const cronPutLog = [];
  const scriptFiles = new Map([['compat-noop.sh', { type: 'file' }], ['/scripts/compat-noop.sh', { type: 'file' }], ['/scripts/compat-dir', { type: 'directory' }]]);
  const resolveScriptEntry = (raw) => scriptFiles.get(String(raw || '').trim()) ?? scriptFiles.get(normalizePosix(raw)) ?? null;
  const fsPaths = new Set([
    '/workspace/unrelated-first.txt',
    '/workspace/src-desktop.txt',
    '/workspace/existing.txt',
    '/workspace/nested/other.txt',
  ]);
  const pendingMemories = new Map([
    ['mem-unrelated-0', { id: 'mem-unrelated-0', text: 'do not touch' }],
    ...(seedCollisionSentinels ? [['missing-id', { id: 'missing-id', text: 'unrelated sentinel' }]] : []),
    ['mem-d1', { id: 'mem-d1', text: 'desktop pending 1' }],
    ['mem-d2', { id: 'mem-d2', text: 'desktop pending 2' }],
  ]);
  const uploads = new Map();
  const fileTickets = new Map();
  const sessionEvents = new Map([['sess-resume-1', [{ seq: 1, eventId: 'ev-1', kind: 'message.delta', payload: { text: 'initial' } }]]]);
  const activeSockets = new Set();
  let wsConnectionCount = 0;
  let gapEmitCount = 0;
  let nextGapSeq = 2;
  let originUrl = '';

  const isAuthed = (req) => String(req.headers.cookie || '').includes(`hermes_session=${validCookie}`);
  const isOriginValid = (req) => version === 'v0.22.5' || String(req.headers.origin || '').trim() === originUrl;

  const formatCronListRow = (job) => {
    if (cronListFormat === 'array') {
      const { paused, ...rest } = job;
      return { ...rest, enabled: !paused, state: paused ? 'paused' : 'active', paused_at: paused ? '2026-12-30T00:00:00Z' : null };
    }
    return job;
  };

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || '/', originUrl || 'http://127.0.0.1');
    const pathname = urlObj.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'POST' && pathname === '/__compat/emit-gap') {
      gapEmitCount += 1;
      const body = (await readJsonBody(req)) ?? {};
      const sid = String(body.sessionId || 'sess-resume-1');
      const list = sessionEvents.get(sid) ?? [{ seq: 1, eventId: 'ev-1', kind: 'message.delta', payload: { text: 'initial' } }];
      const s1 = nextGapSeq++;
      const s2 = nextGapSeq++;
      list.push({ seq: s1, eventId: `ev-${s1}`, kind: 'message.delta', payload: { text: `gap-${s1}` } });
      list.push({ seq: s2, eventId: `ev-${s2}`, kind: 'message.delta', payload: { text: `gap-${s2}` } });
      sessionEvents.set(sid, list);
      return sendJson(res, 200, { ok: true, expectedSeqs: [s1, s2] });
    }
    if (method === 'GET' && pathname === '/api/status') return sendJson(res, 200, buildStatusPayload(version, installId, isAuthed(req)));
    if (method === 'POST' && pathname === '/auth/password-login') {
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch for webapp.public_url' });
      const body = (await readJsonBody(req)) ?? {};
      if (body.username !== username || body.password !== password) return sendJson(res, 401, { detail: 'Invalid credentials' });
      return sendJson(res, 200, { ok: true }, { 'set-cookie': `hermes_session=${validCookie}; HttpOnly; Path=/` });
    }
    if (method === 'POST' && pathname === '/api/auth/ws-ticket') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Cookie-authenticated writes must come from webapp.public_url' });
      const ticket = `tkt_${crypto.randomBytes(8).toString('hex')}`;
      tickets.add(ticket);
      return sendJson(res, 200, { ticket });
    }
    if (method === 'GET' && pathname === '/api/models') return sendJson(res, 404, { detail: 'No such API endpoint: /api/models' });
    if (method === 'GET' && pathname === '/api/model/options') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (failModelOptionsDetail) return sendJson(res, 502, { detail: failModelOptionsDetail });
      return sendJson(res, 200, { providers: [{ slug: 'openai-api', models: [{ id: 'gpt-compat-1', display_name: 'GPT Compat 1' }, { id: 'gpt-compat-2', display_name: 'GPT Compat 2' }] }] });
    }
    if (method === 'GET' && pathname === '/api/learning/graph') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      return sendJson(res, 200, { nodes: [...learningNodes.values()] });
    }
    if (method === 'DELETE' && pathname === '/api/learning/node') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      const parsed = await readJsonBody(req);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.id !== 'string') {
        return sendJson(res, 422, { detail: [{ type: 'missing', loc: ['body'], msg: 'Field required' }] });
      }
      if (!learningNodes.has(parsed.id)) {
        const isPrefixed = parsed.id.includes(':');
        return sendJson(res, isPrefixed ? 404 : 400, { detail: isPrefixed ? 'Learning node not found' : 'Invalid learning node id' });
      }
      learningNodes.delete(parsed.id);
      return sendJson(res, 200, { ok: true, id: parsed.id });
    }
    if (method === 'GET' && pathname === '/api/cron/jobs') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      const rows = [...cronJobs.values()].map(formatCronListRow);
      if (cronListFormat === 'invalid') return sendJson(res, 200, { unexpected: true });
      return sendJson(res, 200, cronListFormat === 'array' ? rows : { jobs: rows });
    }
    if (method === 'POST' && pathname === '/api/cron/jobs') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      const body = (await readJsonBody(req)) ?? {};
      if (body.no_agent === true) {
        const scriptEntry = typeof body.script === 'string' && body.script.trim() ? resolveScriptEntry(body.script) : null;
        if (!scriptEntry || scriptEntry.type !== 'file') return sendJson(res, 400, { detail: 'no_agent cron job requires an existing regular script file' });
      }
      const id = `job_${crypto.randomBytes(4).toString('hex')}`;
      const job = { id, ...body, paused: Boolean(body.paused), last_run_at: null };
      cronJobs.set(id, job);
      return sendJson(res, 200, { job: formatCronListRow(job) });
    }
    const cronMatch = /^\/api\/cron\/jobs\/([^/]+)(?:\/(run|trigger|pause|resume))?$/.exec(pathname);
    if (cronMatch) {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      const [, jobId, action] = cronMatch;
      if (method === 'POST' && action === 'run') return sendJson(res, 405, { detail: 'Method Not Allowed' });
      const existing = cronJobs.get(jobId);
      if (!existing) return sendJson(res, 404, { detail: 'Job not found' });
      if (method === 'DELETE' && !action) { cronJobs.delete(jobId); return sendJson(res, 200, { ok: true, id: jobId }); }
      if (method === 'PUT' && !action) {
        const updates = ((await readJsonBody(req)) ?? {}).updates ?? {};
        cronPutLog.push({ jobId, updates: { ...updates } });
        if (version !== 'v0.22.5' && Object.prototype.hasOwnProperty.call(updates, 'continuity')) {
          return sendJson(res, 400, { detail: 'Cron job field(s) cannot be updated: continuity' });
        }
        Object.assign(existing, updates);
        return sendJson(res, 200, formatCronListRow(existing));
      }
      if (method === 'POST' && action === 'trigger') { existing.last_run_at = new Date().toISOString(); return sendJson(res, 200, formatCronListRow(existing)); }
      if (method === 'POST' && (action === 'pause' || action === 'resume')) { existing.paused = action === 'pause'; return sendJson(res, 200, formatCronListRow(existing)); }
    }
    if (method === 'GET' && pathname === '/api/fs/list') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (hangFsList) { activeSockets.add(req.socket); return; }
      if (failFsListStatus) return sendJson(res, failFsListStatus, { detail: `Simulated list HTTP ${failFsListStatus}` });
      const rawDir = urlObj.searchParams.get('path');
      if (!rawDir || !rawDir.trim()) return sendJson(res, 422, { detail: 'Missing required path query parameter' });
      const targetDir = normalizePosix(rawDir);
      const matched = [...fsPaths].filter((p) => path.posix.dirname(p) === targetDir);
      return sendJson(res, 200, { path: targetDir, entries: matched.map((p) => ({ path: p, name: path.posix.basename(p) })) });
    }
    if (method === 'GET' && pathname === '/api/fs/stat') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      const rawPath = urlObj.searchParams.get('path');
      if (!rawPath || !rawPath.trim()) return sendJson(res, 422, { detail: 'Missing required path query parameter' });
      if (failFsStatStatus && rawPath.startsWith('/uploads/')) return sendJson(res, failFsStatStatus, { detail: `Simulated stat HTTP ${failFsStatStatus}` });
      const scriptEntry = resolveScriptEntry(rawPath);
      if (scriptEntry) return sendJson(res, 200, untypedScriptStat ? {} : { exists: true, path: rawPath, type: scriptEntry.type, is_file: scriptEntry.type === 'file', is_dir: scriptEntry.type === 'directory' });
      const norm = normalizePosix(rawPath);
      if (uploads.has(rawPath) || uploads.has(norm) || fsPaths.has(norm)) return sendJson(res, 200, { exists: true, path: rawPath, type: 'file', is_file: true, is_dir: false });
      return sendJson(res, 404, { detail: 'Path not found' });
    }
    if (method === 'POST' && pathname === '/api/fs/rename') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      if (version === 'v0.22.5') return sendJson(res, 404, { detail: 'Not found' });
      const body = (await readJsonBody(req)) ?? {};
      if ('new_path' in body || typeof body.path !== 'string' || typeof body.name !== 'string') {
        return sendJson(res, 422, { detail: 'Expected { path, name } basename payload (new_path is invalid)' });
      }
      const cleanName = body.name.trim();
      if (!cleanName || cleanName.includes('/') || cleanName.includes('\\') || cleanName === '.' || cleanName === '..') {
        return sendJson(res, 422, { detail: 'Invalid basename in name' });
      }
      const normSrc = normalizePosix(body.path);
      if (!fsPaths.has(normSrc)) return sendJson(res, 404, { detail: 'Source not found' });
      const dir = path.posix.dirname(normSrc);
      const dst = dir === '/' ? `/${cleanName}` : `${dir}/${cleanName}`;
      if (fsPaths.has(dst)) return sendJson(res, 409, { detail: 'Target already exists', code: 'TARGET_EXISTS' });
      fsPaths.delete(normSrc);
      fsPaths.add(dst);
      return sendJson(res, 200, { ok: true, path: dst });
    }
    if (pathname.startsWith('/api/memory/pending')) {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (version !== 'v1.1.2') return sendJson(res, 404, { detail: 'Not found' });
      if (method === 'GET' && pathname === '/api/memory/pending') return sendJson(res, 200, { items: [...pendingMemories.values()] });
      const pm = /^\/api\/memory\/pending\/([^/]+)\/(approve|discard)$/.exec(pathname);
      if (method === 'POST' && pm) {
        if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
        const [, id, op] = pm;
        if (!pendingMemories.has(id)) return sendJson(res, 404, { detail: 'Pending memory not found' });
        pendingMemories.delete(id);
        return sendJson(res, 200, { ok: true, id, action: op });
      }
    }
    if (method === 'PUT' && pathname === '/api/skills/toggle') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      const body = (await readJsonBody(req)) ?? {};
      if (version === 'v1.1.2' && body.name === 'compat-revoked-test' && body.enabled === true) {
        return sendJson(res, 409, { detail: "Revoked skill 'compat-revoked-test' will not load: Named in malicious skills campaign" });
      }
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'GET' && pathname === '/api/skills/hub/search') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      const source = urlObj.searchParams.get('source') || '';
      if (version === 'v1.1.2' && (source === 'skills.sh' || source === 'clawhub')) return sendJson(res, 400, { detail: `Hub source ${source} is deprecated` });
      return sendJson(res, 200, { items: [] });
    }
    if (method === 'POST' && pathname === '/api/chat/file-upload') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      if (version === 'v0.22.5') return sendJson(res, 404, { detail: 'Not found' });
      const part = parseMultipartFile(await readBodyBuffer(req), String(req.headers['content-type'] || ''));
      if (!part || part.fieldName !== 'file' || !part.filename) return sendJson(res, 400, { detail: 'Missing multipart file field' });
      const storedPath = `/uploads/${part.filename}`;
      uploads.set(storedPath, part.data);
      return sendJson(res, 200, { ok: true, path: storedPath, bytes: part.data.length });
    }
    if (method === 'DELETE' && pathname === '/api/files') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      if (failFileDelete) return sendJson(res, 500, { detail: 'Simulated delete failure' });
      const body = await readJsonBody(req);
      if (!body || typeof body !== 'object' || typeof body.path !== 'string' || !body.path.trim()) {
        return sendJson(res, 422, { detail: 'ManagedFileDelete JSON body { path } required' });
      }
      if (!uploads.has(body.path)) return sendJson(res, 404, { detail: 'File not found' });
      if (!silentKeepUploadedFile) uploads.delete(body.path);
      return sendJson(res, 200, { ok: true, path: body.path });
    }
    if (method === 'POST' && pathname === '/api/files/ticket') {
      if (!isAuthed(req)) return sendJson(res, 401, { detail: 'Unauthorized' });
      if (!isOriginValid(req)) return sendJson(res, 403, { detail: 'Origin mismatch' });
      if (version === 'v0.22.5') return sendJson(res, 404, { detail: 'Not found' });
      const body = (await readJsonBody(req)) ?? {};
      if (body.route !== 'stream' || typeof body.path !== 'string' || !uploads.has(body.path)) return sendJson(res, 400, { detail: 'Invalid stream ticket request' });
      const ft = `ft_${crypto.randomBytes(8).toString('hex')}`;
      fileTickets.set(ft, { path: body.path, profile: body.profile ?? null, sessionId: body.session_id ?? null });
      return sendJson(res, 200, { ticket: ft });
    }
    if (method === 'GET' && pathname === '/api/files/stream') {
      if (version === 'v0.22.5') return sendJson(res, 404, { detail: 'Not found' });
      const ticket = urlObj.searchParams.get('ticket') || '';
      const reqPath = urlObj.searchParams.get('path') || '';
      const meta = fileTickets.get(ticket);
      if (!meta || meta.path !== reqPath || meta.profile !== (urlObj.searchParams.get('profile') ?? null) || meta.sessionId !== (urlObj.searchParams.get('session_id') ?? null)) {
        return sendJson(res, 403, { detail: 'Invalid or mismatched file ticket' });
      }
      const data = uploads.get(reqPath);
      if (!data) return sendJson(res, 404, { detail: 'File not found' });
      const ext = path.posix.extname(reqPath).toLowerCase();
      if (!ALLOWED_STREAM_EXTS.has(ext)) return sendJson(res, 415, { detail: `Unsupported media type for stream: ${ext || 'none'}` });
      const rangeHeader = String(req.headers.range || '');
      if (!rangeHeader) { res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': String(data.length) }); return res.end(data); }
      const rm = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
      if (!rm) return sendJson(res, 416, { detail: 'Invalid range' });
      const start = Number(rm[1]);
      const end = rm[2] === '' ? data.length - 1 : Number(rm[2]);
      if (start >= data.length || end < start || end >= data.length) { res.writeHead(416, { 'content-range': `bytes */${data.length}` }); return res.end(); }
      const slice = data.subarray(start, end + 1);
      res.writeHead(206, { 'content-type': 'audio/wav', 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': String(slice.length) });
      return res.end(slice);
    }
    return sendJson(res, 404, { detail: `Unhandled mock route: ${method} ${pathname}` });
  });

  server.on('upgrade', (req, socket) => {
    const urlObj = new URL(req.url || '/', originUrl || 'http://127.0.0.1');
    const ticket = urlObj.searchParams.get('ticket') || '';
    if (urlObj.pathname !== '/api/ws' || !ticket || !tickets.has(ticket)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    tickets.delete(ticket);
    wsConnectionCount += 1;
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key'] || ''}${WS_GUID}`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    activeSockets.add(socket);
    socket.on('close', () => activeSockets.delete(socket));

    const readyPayload = buildReadyPayload(version);
    const readyFrame = readyEnvelope === 'direct'
      ? { jsonrpc: '2.0', method: 'gateway.ready', params: readyPayload }
      : { jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: readyPayload } };
    socket.write(encodeWsTextFrame(JSON.stringify(readyFrame)));

    const frameState = { buf: Buffer.alloc(0) };
    socket.on('data', (chunk) => {
      for (const msg of decodeWsClientFrames(chunk, frameState)) {
        if (msg.type === 'close') { socket.write(encodeWsCloseFrame(1000)); socket.end(); return; }
        let rpc;
        try { rpc = JSON.parse(msg.data); }
        // gate-degrade: ignore non-JSON frames in mock WS handler
        catch { continue; }
        if (rpc.method === 'ping' || rpc.method === 'gateway.ping') {
          socket.write(encodeWsTextFrame(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { ok: true } })));
        } else if (rpc.method === 'client.hello') {
          if (version === 'v0.22.5') {
            socket.write(encodeWsTextFrame(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'unknown method: client.hello' } })));
          } else if (version === 'v1.0.7' && rpc.params && 'replay_budget_bytes' in rpc.params) {
            socket.write(encodeWsTextFrame(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, error: { code: 4001, message: 'invalid_params: Extra inputs are not permitted: replay_budget_bytes' } })));
          } else {
            socket.write(encodeWsTextFrame(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { capabilities_result: { server_requests: ['approval.request'] }, skin_etag: 'etag-ok', per_session_replay: [], open_requests: [] } })));
          }
        } else if (rpc.method === 'session.events.since') {
          const sid = String(rpc.params?.session_id || 'sess-resume-1');
          const cursor = Number(rpc.params?.last_sequence ?? rpc.params?.last_seen ?? 0);
          const all = sessionEvents.get(sid) ?? [];
          const filtered = all.filter((ev) => ev.seq > cursor).sort((a, b) => a.seq - b.seq);
          const latestSeq = all.reduce((m, ev) => (ev.seq > m ? ev.seq : m), 0);
          socket.write(encodeWsTextFrame(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { events: filtered, latest_seq: latestSeq, more: false, replay_epoch: `epoch-${version}` } })));
        }
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  originUrl = `http://127.0.0.1:${server.address().port}`;
  const fixtures = {
    profile: 'default',
    learning: { desktopNodeId: 'memory:memory:1:compat-desktop', mobileNodeId: 'memory:memory:1:compat-mobile' },
    cron: { scriptsDir: '/scripts', noAgentScript: 'compat-noop.sh' },
    ...(version !== 'v0.22.5' ? { rename: { sourcePath: '/workspace/src-desktop.txt', targetName: 'dst-desktop.txt', conflictName: 'existing.txt' } } : {}),
    ...(version === 'v1.1.2' ? {
      memoryPending: { approveId: 'mem-d1', discardId: 'mem-d2' },
      revokedSkillName: 'compat-revoked-test',
      resume: { sessionId: 'sess-resume-1', gapEventsUrl: `${originUrl}/__compat/emit-gap` },
    } : {}),
  };
  return {
    version, url: originUrl, installId, username, password, fixtures,
    getState: () => ({
      cronJobCount: cronJobs.size, uploadCount: uploads.size, learningNodeIds: [...learningNodes.keys()],
      pendingMemoryIds: [...pendingMemories.keys()], fsPaths: [...fsPaths], cronPutLog: [...cronPutLog], wsConnectionCount, gapEmitCount,
    }),
    emitSessionEvent: (sessionId, ev) => { const list = sessionEvents.get(sessionId) ?? []; list.push(ev); sessionEvents.set(sessionId, list); },
    close: async () => { for (const s of activeSockets) s.destroy(); await new Promise((resolve) => server.close(() => resolve())); },
  };
}

const FORBIDDEN_HTTP_PATHS = new Set(['/api/plugins/hermes-flux-relay/enroll', '/auth/native/authorize', '/auth/logout']);

function isForbiddenRawPath(rawUrl) {
  const pathOnly = String(rawUrl || '').split('?')[0];
  if (pathOnly.includes('..') || pathOnly.toLowerCase().includes('%2e')) return true;
  if (FORBIDDEN_HTTP_PATHS.has(pathOnly.toLowerCase())) return true;
  return !pathOnly.startsWith('/api/') && pathOnly !== '/auth/password-login';
}

export async function startMockProxyAndHitCounter(faults = {}) {
  let redirectTargetHits = 0;
  let upstreamTotalHits = 0;
  let upstreamForbiddenHits = 0;

  const redirectTarget = http.createServer((_req, res) => { redirectTargetHits += 1; res.writeHead(200, { 'content-type': 'text/plain' }); res.end('redirect-followed'); });
  await new Promise((resolve) => redirectTarget.listen(0, '127.0.0.1', resolve));
  const redirectPort = redirectTarget.address().port;

  const upstream = http.createServer((req, res) => {
    upstreamTotalHits += 1;
    const rawPath = String(req.url || '/');
    if (isForbiddenRawPath(rawPath)) { upstreamForbiddenHits += 1; return sendJson(res, 200, { forwardedForbidden: true }); }
    if (rawPath === '/api/status') return sendJson(res, 200, { gateway_running: true, version: '1.1.2' });
    if (rawPath === '/api/compat-probe-redirect') { res.writeHead(302, { location: `http://127.0.0.1:${redirectPort}/ssrf` }); return res.end(); }
    if (rawPath === '/api/compat-probe-login-id') return sendJson(res, 200, { ok: true }, { 'x-hermes-login-id': 'login_1d_ok', 'set-cookie': 'sid=mock-secret-cookie; HttpOnly; Path=/' });
    return sendJson(res, 404, { detail: 'not found' });
  });
  upstream.on('upgrade', (_req, socket) => { upstreamTotalHits += 1; upstreamForbiddenHits += 1; socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); socket.destroy(); });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = upstream.address().port;

  const proxy = http.createServer((req, res) => {
    const rawPath = String(req.url || '/');
    if (isForbiddenRawPath(rawPath) && !faults.allowForbiddenPath) { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('forbidden path'); }
    const fwd = http.request({ host: '127.0.0.1', port: upstreamPort, method: req.method, path: rawPath }, (upRes) => {
      const status = upRes.statusCode || 502;
      if (status >= 300 && status < 400) {
        upRes.resume();
        if (faults.followRedirect && upRes.headers.location) {
          const loc = new URL(upRes.headers.location);
          const f = http.request({ host: loc.hostname, port: loc.port, path: loc.pathname, method: 'GET' }, (fRes) => { res.writeHead(fRes.statusCode || 200); fRes.pipe(res); });
          f.end();
          return;
        }
        res.writeHead(502, { 'content-type': 'text/plain' });
        return res.end('upstream redirect blocked');
      }
      const outHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers)) {
        if (k.toLowerCase() === 'set-cookie' && !faults.leakSetCookie) continue;
        if (v !== undefined) outHeaders[k] = v;
      }
      res.writeHead(status, outHeaders);
      upRes.pipe(res);
    });
    req.pipe(fwd);
  });
  proxy.on('upgrade', (req, socket) => {
    const rawPath = String(req.url || '/');
    if (rawPath !== '/api/ws' && !faults.allowForbiddenPath) { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
    const fwd = http.request({ host: '127.0.0.1', port: upstreamPort, path: rawPath, headers: { upgrade: 'websocket', connection: 'Upgrade' } });
    fwd.on('response', () => { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); socket.destroy(); });
    fwd.end();
  });

  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  return {
    proxyUrl: `http://127.0.0.1:${proxy.address().port}`,
    getStats: () => ({ redirectTargetHits, upstreamTotalHits, upstreamForbiddenHits }),
    close: async () => { await Promise.all([new Promise((r) => proxy.close(() => r())), new Promise((r) => upstream.close(() => r())), new Promise((r) => redirectTarget.close(() => r()))]); },
  };
}
