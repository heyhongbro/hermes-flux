/**
 * Compiled client module loader (Electron IPC shim & pathToFileURL isolation)
 * and 3-version HTTP/WS/Streaming/Proxy-Boundary probes with strict fixture manifests
 * and cross-mode verified finally cleanup.
 * (scripts/e2e/compat-matrix/probes.mjs)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { MatrixConfigError, validateStrictUrl } from './config.mjs';

const require = createRequire(import.meta.url);

async function importFromRoot(fluxRoot, relPath) {
  const abs = path.resolve(fluxRoot, relPath);
  if (!fs.existsSync(abs)) {
    throw new MatrixConfigError(`Missing compiled artifact "${relPath}". Run "npm run build" first.`, 'MISSING_BUILD_ARTIFACT');
  }
  return await import(pathToFileURL(abs).href);
}

/** Load Desktop IPC handlers via minimal Electron Module._load shim, restored in finally. */
export function loadDesktopIpcHandlers(fluxRoot) {
  const cjsPath = path.resolve(fluxRoot, 'packages/desktop/dist/main/ipc.cjs');
  if (!fs.existsSync(cjsPath)) throw new MatrixConfigError('Missing compiled Desktop IPC bundle. Run "npm run build" first.', 'MISSING_BUILD_ARTIFACT');
  const handlers = new Map();
  const prevLoad = Module._load;
  Module._load = function mockElectronLoad(request, parent, isMain) {
    if (request === 'electron') {
      return {
        ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), removeHandler: (ch) => handlers.delete(ch), on: () => {} },
        BrowserWindow: class {}, shell: {}, dialog: {}, app: { getPath: () => '', isPackaged: false },
        clipboard: {}, protocol: { handle: () => {} }, safeStorage: { isEncryptionAvailable: () => false }, net: {},
      };
    }
    return prevLoad.call(this, request, parent, isMain);
  };
  let ipcMod;
  try { delete require.cache[cjsPath]; ipcMod = require(cjsPath); } finally { Module._load = prevLoad; }
  ipcMod.registerIpcHandlers({ isDestroyed: () => false, isFullScreen: () => false, isMaximized: () => false, on: () => {}, webContents: { send: () => {}, isDestroyed: () => false } });
  return handlers;
}

export async function loadClientModules(fluxRoot, { require1b = false } = {}) {
  const core = await importFromRoot(fluxRoot, 'packages/core/dist/index.js');
  for (const name of ['aggregateMultiGatewaySnapshots', 'reduceGatewayEvent', 'parseGatewayReadyParams', 'HermesGatewayClient', 'GatewayConnectionPool', 'RelayTunnelClient', 'resumeSessionAfterMigration']) {
    if (typeof core[name] !== 'function') throw new MatrixConfigError(`Missing required Core export "${name}"`, 'MISSING_CORE_EXPORT');
  }
  const missing1b = ['createGatewayCapabilityStore', 'resolveCapabilityFeedback', 'classifySkillsRestError', 'classifySkillsRpcError'].filter((name) => typeof core[name] !== 'function');
  if (require1b && missing1b.length > 0) throw new MatrixConfigError(`--require-1b set, missing 1B exports: ${missing1b.join(', ')}`, 'MISSING_1B_EXPORTS');

  const [relayHostBridge, relaySessionResume, learningRest, automationRest, projectDirActions, mobileBridge] = await Promise.all([
    'packages/desktop/dist/main/relayHostBridge.mjs', 'packages/desktop/dist/renderer/gateway/relaySessionResume.mjs',
    'packages/desktop/dist/renderer/learningRest.mjs', 'packages/desktop/dist/renderer/automationRest.mjs',
    'packages/desktop/dist/renderer/services/projectDirectoryActions.mjs', 'packages/mobile/dist/capacitor-bridge.mjs',
  ].map((p) => importFromRoot(fluxRoot, p)));

  return {
    core, has1b: missing1b.length === 0,
    desktop: {
      ipcHandlers: loadDesktopIpcHandlers(fluxRoot), createDesktopRelayHostBridge: relayHostBridge.createDesktopRelayHostBridge,
      createRelaySessionResumeCoordinator: relaySessionResume.createRelaySessionResumeCoordinator, createLearningRest: learningRest.createLearningRest,
      createAutomationRestClient: automationRest.createAutomationRestClient, createProjectDirectoryActions: projectDirActions.createProjectDirectoryActions,
    },
    mobile: { createCapacitorPlatformBridge: mobileBridge.createCapacitorPlatformBridge, createMobileRelayRuntime: mobileBridge.createMobileRelayRuntime },
  };
}

export function createDeterministicWav(totalBytes) {
  assert.ok(totalBytes >= 44, 'WAV fixture must be at least 44 bytes');
  const buf = Buffer.alloc(totalBytes);
  buf.write('RIFF', 0, 'ascii'); buf.writeUInt32LE(totalBytes - 8, 4); buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii'); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24); buf.writeUInt32LE(8000, 28); buf.writeUInt16LE(1, 32); buf.writeUInt16LE(8, 34);
  buf.write('data', 36, 'ascii'); buf.writeUInt32LE(totalBytes - 44, 40);
  for (let i = 44; i < totalBytes; i += 1) buf[i] = (i * 31 + 17) & 0xff;
  return { bytes: new Uint8Array(buf), sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

export function buildMultipartWavPayload(wavBytes, fieldName = 'file', filename = 'compat-sample.wav') {
  const boundary = '----HermesFluxCompatBoundary1D';
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\nContent-Type: audio/wav\r\n\r\n`, 'utf8');
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { body: new Uint8Array(Buffer.concat([head, Buffer.from(wavBytes), tail])), boundary, contentType: `multipart/form-data; boundary=${boundary}` };
}

function createFetchCookieJarWrapper() {
  const origFetch = globalThis.fetch;
  const cookiesByOrigin = new Map();
  globalThis.fetch = async (input, init = {}) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const origin = new URL(urlStr).origin;
    const headers = new Headers(init.headers || {});
    const saved = cookiesByOrigin.get(origin);
    if (saved && !headers.has('cookie')) headers.set('cookie', saved);
    const res = await origFetch(input, { ...init, headers });
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    if (setCookies.length > 0) {
      const pairs = setCookies.map((sc) => sc.split(';')[0].trim()).filter(Boolean);
      if (pairs.length > 0) cookiesByOrigin.set(origin, pairs.join('; '));
    }
    return res;
  };
  return { getCookieForOrigin: (origin) => cookiesByOrigin.get(origin) || '', restore: () => { globalThis.fetch = origFetch; } };
}

function validateManifestSchema(version, fixtures) {
  if (!fixtures || typeof fixtures !== 'object') throw new Error(`Missing fixture manifest for ${version}`);
  const profile = typeof fixtures.profile === 'string' && fixtures.profile.trim() ? fixtures.profile.trim() : 'default';
  const desktopNodeId = typeof fixtures.learning?.desktopNodeId === 'string' ? fixtures.learning.desktopNodeId.trim() : '';
  const mobileNodeId = typeof fixtures.learning?.mobileNodeId === 'string' ? fixtures.learning.mobileNodeId.trim() : '';
  if (!desktopNodeId || !mobileNodeId || desktopNodeId === mobileNodeId) {
    throw new Error(`Fixture manifest for ${version} requires distinct learning.desktopNodeId and learning.mobileNodeId`);
  }
  const noAgentScript = typeof fixtures.cron?.noAgentScript === 'string' ? fixtures.cron.noAgentScript.trim() : '';
  if (!noAgentScript) throw new Error(`Fixture manifest for ${version} requires cron.noAgentScript`);

  let rename = null;
  if (version !== 'v0.22.5') {
    const sourcePath = typeof fixtures.rename?.sourcePath === 'string' ? fixtures.rename.sourcePath.trim() : '';
    const targetName = typeof fixtures.rename?.targetName === 'string' ? fixtures.rename.targetName.trim() : '';
    const conflictName = typeof fixtures.rename?.conflictName === 'string' ? fixtures.rename.conflictName.trim() : '';
    if (!sourcePath || !targetName || !conflictName || targetName === conflictName || targetName.includes('/') || targetName.includes('\\')) {
      throw new Error(`Fixture manifest for ${version} requires valid rename { sourcePath, targetName, conflictName }`);
    }
    rename = { sourcePath, targetName, conflictName };
  }

  let memoryPending = null;
  let resume = null;
  let revokedSkillName = 'compat-revoked-test';
  if (version === 'v1.1.2') {
    const approveId = typeof fixtures.memoryPending?.approveId === 'string' ? fixtures.memoryPending.approveId.trim() : '';
    const discardId = typeof fixtures.memoryPending?.discardId === 'string' ? fixtures.memoryPending.discardId.trim() : '';
    if (!approveId || !discardId || approveId === discardId) throw new Error('Fixture manifest for v1.1.2 requires distinct memoryPending.approveId and memoryPending.discardId');
    memoryPending = { approveId, discardId };
    if (typeof fixtures.revokedSkillName === 'string' && fixtures.revokedSkillName.trim()) revokedSkillName = fixtures.revokedSkillName.trim();
    const sessionId = typeof fixtures.resume?.sessionId === 'string' ? fixtures.resume.sessionId.trim() : '';
    const gapEventsUrl = typeof fixtures.resume?.gapEventsUrl === 'string' ? fixtures.resume.gapEventsUrl.trim() : '';
    if (!sessionId) throw new Error('Fixture manifest for v1.1.2 requires resume.sessionId');
    resume = { sessionId, gapEventsUrl: gapEventsUrl ? validateStrictUrl(gapEventsUrl, ['http:', 'https:'], 'fixtures.resume.gapEventsUrl', 'INVALID_FIXTURE_URL') : '' };
  }
  return { profile, learning: { desktopNodeId, mobileNodeId }, cron: { noAgentScript }, rename, memoryPending, revokedSkillName, resume };
}

async function preflightVerifyManifestExists({ version, baseUrl, desktopProxy, manifest }) {
  const graph = await desktopProxy({ baseUrl, path: '/api/learning/graph', method: 'GET', params: { profile: manifest.profile } });
  const nodeIds = new Set((graph?.nodes ?? []).map((n) => n?.id).filter(Boolean));
  if (!nodeIds.has(manifest.learning.desktopNodeId) || !nodeIds.has(manifest.learning.mobileNodeId)) throw new Error(`Fixture manifest mismatch on ${version}: declared learning node IDs missing before writes`);
  if (manifest.rename) {
    const entries = new Set(((await desktopProxy({ baseUrl, path: '/api/fs/list', method: 'GET', params: { profile: manifest.profile } }))?.entries ?? []).map((e) => e?.path).filter(Boolean));
    const dir = path.posix.dirname(manifest.rename.sourcePath);
    const dstPath = dir === '.' ? manifest.rename.targetName : `${dir}/${manifest.rename.targetName}`;
    const conflictPath = dir === '.' ? manifest.rename.conflictName : `${dir}/${manifest.rename.conflictName}`;
    if (!entries.has(manifest.rename.sourcePath) || !entries.has(conflictPath) || entries.has(dstPath)) throw new Error(`Fixture manifest mismatch on ${version}: rename source/conflict/target paths not in expected pre-write state`);
  }
  if (manifest.memoryPending) {
    const pendingIds = new Set(((await desktopProxy({ baseUrl, path: '/api/memory/pending', method: 'GET' }))?.items ?? []).map((it) => it?.id).filter(Boolean));
    if (!pendingIds.has(manifest.memoryPending.approveId) || !pendingIds.has(manifest.memoryPending.discardId)) throw new Error(`Fixture manifest mismatch on ${version}: declared memory/pending IDs missing before writes`);
  }
}

function extractGatewayReadyPayload(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.method === 'gateway.ready' && msg.params && typeof msg.params === 'object') return msg.params;
  if (msg.method === 'event' && msg.params && typeof msg.params === 'object' && msg.params.type === 'gateway.ready' && msg.params.payload && typeof msg.params.payload === 'object') {
    return msg.params.payload;
  }
  return null;
}

function openRpcWsSession(baseUrl, ticket, deadlineMs) {
  const ws = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}/api/ws?ticket=${encodeURIComponent(ticket)}`);
  const pendingRpc = new Map();
  let resolveReady;
  const readyPromise = new Promise((res, rej) => {
    resolveReady = res;
    const timer = setTimeout(() => rej(new Error(`WS gateway.ready timed out (${deadlineMs}ms)`)), deadlineMs);
    timer.unref?.();
    ws.addEventListener('error', () => { clearTimeout(timer); rej(new Error('WS error before gateway.ready')); });
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    const readyPayload = extractGatewayReadyPayload(msg);
    if (readyPayload) { resolveReady(readyPayload); return; }
    if (msg.id !== undefined && pendingRpc.has(msg.id)) {
      const { resolve } = pendingRpc.get(msg.id);
      pendingRpc.delete(msg.id);
      resolve(msg);
    }
  });
  const rpcCall = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pendingRpc.delete(id); reject(new Error(`RPC ${method} timed out`)); }, deadlineMs);
    timer.unref?.();
    pendingRpc.set(id, { resolve: (val) => { clearTimeout(timer); resolve(val); } });
    ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
  const closeAndWait = () => new Promise((resolve) => { if (ws.readyState === 3) return resolve(); ws.addEventListener('close', () => resolve(), { once: true }); ws.close(); });
  return { readyPromise, rpcCall, closeAndWait };
}

function assertValidSessionResumedResult(result, label) {
  assert.ok(result !== null && typeof result === 'object', `${label}: result must be non-null object`);
  assert.ok(result.capabilities_result !== null && typeof result.capabilities_result === 'object', `${label}: capabilities_result required`);
  assert.ok(Array.isArray(result.capabilities_result.server_requests), `${label}: server_requests must be Array`);
  assert.ok(Array.isArray(result.per_session_replay), `${label}: per_session_replay must be Array`);
  assert.ok(Array.isArray(result.open_requests), `${label}: open_requests must be Array`);
}

async function runWsContractChecks({ baseUrl, ticket, mintFreshWsTicket, version, deadlineMs, resume, onEmitGapEvents, createResume }) {
  const conn1 = openRpcWsSession(baseUrl, ticket, deadlineMs);
  let readyPayload;
  try {
    readyPayload = await conn1.readyPromise;
    const readyKeys = Object.keys(readyPayload).sort();
    if (version === 'v0.22.5') {
      assert.equal(readyKeys.length, 4);
      assert.equal((await conn1.rpcCall(1, 'client.hello', { capabilities: {} })).error?.code, -32601);
    } else if (version === 'v1.0.7') {
      assert.equal(readyKeys.length, 10);
      assert.equal(readyPayload.reply_surface, true);
      assert.equal('replay_paging' in readyPayload, false);
      assertValidSessionResumedResult((await conn1.rpcCall(1, 'client.hello', { capabilities: {} })).result, 'v1.0.7 client.hello');
      assert.equal((await conn1.rpcCall(2, 'client.hello', { capabilities: {}, replay_budget_bytes: 65536 })).error?.code, 4001);
    } else {
      assert.equal(readyKeys.length, 12);
      assert.equal(readyPayload.replay_paging, true);
      assert.equal(typeof readyPayload.hud_origin, 'boolean', 'v1.1.2 hud_origin must be boolean');
      assertValidSessionResumedResult((await conn1.rpcCall(1, 'client.hello', { capabilities: {}, replay_budget_bytes: 65536 })).result, 'v1.1.2 client.hello');
    }
  } finally {
    await conn1.closeAndWait();
  }

  let resumedSeqs = [];
  if (version === 'v1.1.2') {
    assert.ok(typeof createResume === 'function', 'Missing createRelaySessionResumeCoordinator');
    assert.ok(resume?.sessionId, 'v1.1.2 reconnect resume requires resume.sessionId');
    let expectedSeqs;
    if (typeof onEmitGapEvents === 'function') {
      const produced = await onEmitGapEvents(resume.sessionId);
      expectedSeqs = Array.isArray(produced) ? produced : [2, 3];
    } else if (resume.gapEventsUrl) {
      const gapRes = await fetch(resume.gapEventsUrl, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: resume.sessionId, version }), signal: AbortSignal.timeout(deadlineMs),
      });
      assert.equal(gapRes.status, 200, `Gap event producer failed with HTTP ${gapRes.status}`);
      expectedSeqs = (await gapRes.json())?.expectedSeqs;
    } else {
      throw new Error('v1.1.2 reconnect resume requires onEmitGapEvents or fixtures.resume.gapEventsUrl');
    }
    assert.ok(Array.isArray(expectedSeqs) && expectedSeqs.length > 0, 'Gap event producer must emit non-empty expectedSeqs');
    const freshTicket = await mintFreshWsTicket();
    assert.ok(typeof freshTicket === 'string' && freshTicket.length > 0 && freshTicket !== ticket);
    const conn2 = openRpcWsSession(baseUrl, freshTicket, deadlineMs);
    try {
      await conn2.readyPromise;
      const coord = createResume({
        getGatewayUrl: () => 'https://inst_mock_1d.relay.hermes.internal', getActiveSessionId: () => resume.sessionId,
        getClient: () => ({ async fetchSessionEventsSince({ sessionId, cursor }) { const resp = await conn2.rpcCall(20 + cursor, 'session.events.since', { session_id: sessionId, last_sequence: cursor }); return { events: resp.result?.events ?? [] }; } }),
      });
      const baselineSeq = Math.max(0, Math.min(...expectedSeqs) - 1);
      if (baselineSeq > 0) coord.recordEvent(resume.sessionId, { seq: baselineSeq, eventId: `ev-${baselineSeq}`, kind: 'message.delta', payload: { text: 'baseline' } });
      const merged = await coord.resumeIfRelayReconnected(resume.sessionId);
      assert.ok(Array.isArray(merged) && merged.length >= expectedSeqs.length, 'Reconnect resume must replay non-empty gap events');
      resumedSeqs = merged.map((e) => e.seq);
      for (let i = 1; i < resumedSeqs.length; i += 1) assert.ok(resumedSeqs[i] > resumedSeqs[i - 1]);
      for (const reqSeq of expectedSeqs) assert.ok(resumedSeqs.includes(reqSeq), `Reconnect resume missing expected seq ${reqSeq}`);
    } finally {
      await conn2.closeAndWait();
    }
  }
  return { readyKeyCount: Object.keys(readyPayload).length, readyPayload, resumedSeqs };
}

async function runStreamingRangeChecks({ baseUrl, cookieHeader, deadlineMs, mode, cleanup }) {
  const payloadBytes = mode === 'live' ? 256 * 1024 : 64 * 1024;
  const splitPoint = mode === 'live' ? 65536 : 32768;
  const wav = createDeterministicWav(payloadBytes);
  const { body, contentType } = buildMultipartWavPayload(wav.bytes, 'file', 'compat-1d.wav');
  const authHeaders = { origin: new URL(baseUrl).origin, cookie: cookieHeader };

  const uploadRes = await fetch(`${baseUrl}/api/chat/file-upload`, { method: 'POST', headers: { ...authHeaders, 'content-type': contentType }, body, signal: AbortSignal.timeout(deadlineMs) });
  assert.equal(uploadRes.status, 200);
  const uploadJson = await uploadRes.json();
  assert.ok(typeof uploadJson.path === 'string' && uploadJson.path.endsWith('.wav'));
  const uploadedWav = { path: uploadJson.path, ticket: '' };
  cleanup.uploadedFiles.push(uploadedWav);

  const ticketRes = await fetch(`${baseUrl}/api/files/ticket`, { method: 'POST', headers: { ...authHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ route: 'stream', path: uploadJson.path }), signal: AbortSignal.timeout(deadlineMs) });
  assert.equal(ticketRes.status, 200);
  const { ticket } = await ticketRes.json();
  uploadedWav.ticket = ticket;
  const streamUrl = `${baseUrl}/api/files/stream?${new URLSearchParams({ path: uploadJson.path, ticket })}`;

  const part1 = await fetch(streamUrl, { headers: { range: `bytes=0-${splitPoint - 1}` }, signal: AbortSignal.timeout(deadlineMs) });
  assert.equal(part1.status, 206);
  assert.equal(part1.headers.get('content-range'), `bytes 0-${splitPoint - 1}/${wav.bytes.length}`);
  const b1 = Buffer.from(await part1.arrayBuffer());

  const part2 = await fetch(streamUrl, { headers: { range: `bytes=${splitPoint}-${wav.bytes.length - 1}` }, signal: AbortSignal.timeout(deadlineMs) });
  assert.equal(part2.status, 206);
  assert.equal(part2.headers.get('content-range'), `bytes ${splitPoint}-${wav.bytes.length - 1}/${wav.bytes.length}`);
  const b2 = Buffer.from(await part2.arrayBuffer());
  assert.equal(crypto.createHash('sha256').update(Buffer.concat([b1, b2])).digest('hex'), wav.sha256);
  assert.equal((await fetch(streamUrl, { headers: { range: 'bytes=999999-1000000' }, signal: AbortSignal.timeout(deadlineMs) })).status, 416);

  const binPart = buildMultipartWavPayload(new Uint8Array([1, 2, 3, 4]), 'file', 'compat-1d-bad.bin');
  const binUpload = await fetch(`${baseUrl}/api/chat/file-upload`, { method: 'POST', headers: { ...authHeaders, 'content-type': binPart.contentType }, body: binPart.body, signal: AbortSignal.timeout(deadlineMs) });
  assert.equal(binUpload.status, 200);
  const binJson = await binUpload.json();
  const uploadedBin = { path: binJson.path, ticket: '' };
  cleanup.uploadedFiles.push(uploadedBin);
  const { ticket: binTicket } = await (await fetch(`${baseUrl}/api/files/ticket`, { method: 'POST', headers: { ...authHeaders, 'content-type': 'application/json' }, body: JSON.stringify({ route: 'stream', path: binJson.path }), signal: AbortSignal.timeout(deadlineMs) })).json();
  uploadedBin.ticket = binTicket;
  assert.equal((await fetch(`${baseUrl}/api/files/stream?${new URLSearchParams({ path: binJson.path, ticket: binTicket })}`, { signal: AbortSignal.timeout(deadlineMs) })).status, 415);
  return { bytes: wav.bytes.length, sha256Match: true, range416: true, binStream415: true };
}

export async function runVersionProbes({ version, baseUrl, username, password, modules, mode = 'offline', fixtures, deadlineMs = 15_000, onEmitGapEvents, injectFailureAfterWrite = false }) {
  const manifest = validateManifestSchema(version, fixtures);
  const cleanup = { cronJobIds: [], uploadedFiles: [], renames: [] };
  const unauthJson = await (await fetch(`${baseUrl}/api/status`, { signal: AbortSignal.timeout(deadlineMs) })).json();
  if (version === 'v0.22.5') assert.ok(Boolean(unauthJson.install_id));
  else assert.equal(unauthJson.install_id ?? null, null);

  const authHandler = modules.desktop.ipcHandlers.get('gateway:authenticate');
  const proxyHandler = modules.desktop.ipcHandlers.get('gateway:http-proxy');
  const desktopAuth = await authHandler({}, { url: baseUrl, username, password });
  assert.equal(desktopAuth.ok, true, `Desktop auth failed on ${version}`);
  assert.ok(Boolean(desktopAuth.installId) && Boolean(desktopAuth.ticket));

  const desktopProxy = (opts) => proxyHandler({}, opts);
  const jar = createFetchCookieJarWrapper();
  const cleanupErrors = [];
  let primaryError = null;
  let probeResult = null;
  try {
    const mobileBridge = modules.mobile.createCapacitorPlatformBridge({ platform: 'web', userAgent: 'Mozilla/5.0 (Linux; Android 14)', isPluginAvailable: () => false });
    const mobileAuth = await mobileBridge.authenticateGateway({ url: baseUrl, username, password });
    assert.equal(mobileAuth.ok, true);
    assert.ok(Boolean(mobileAuth.installId));
    const origin = new URL(baseUrl).origin;
    const cookieHeader = jar.getCookieForOrigin(origin);

    const authStatusBody = await desktopProxy({ baseUrl, path: '/api/status', method: 'GET' });
    const rawVersion = typeof desktopAuth.rawVersion === 'string' && desktopAuth.rawVersion ? desktopAuth.rawVersion : (typeof authStatusBody?.version === 'string' ? authStatusBody.version : null);
    assert.ok(rawVersion, `Authenticated /api/status missing version on ${version}`);
    const statusVerified = typeof desktopAuth.statusVerified === 'boolean' ? desktopAuth.statusVerified : Boolean(authStatusBody && typeof authStatusBody === 'object' && authStatusBody.install_id);
    const statusMetadata = desktopAuth.statusMetadata ?? {
      ...(typeof authStatusBody?.fs_rename === 'boolean' ? { fsRename: authStatusBody.fs_rename } : {}),
      ...(Array.isArray(authStatusBody?.config_unset) ? { configUnset: authStatusBody.config_unset } : {}),
    };

    // Fail-closed pre-flight check: verify ALL declared manifest fixtures exist BEFORE any write!
    await preflightVerifyManifestExists({ version, baseUrl, desktopProxy, manifest });

    if (version !== 'v0.22.5') {
      const wrongOriginWrite = await fetch(`${baseUrl}/api/auth/ws-ticket`, { method: 'POST', headers: { origin: 'http://wrong-origin.example', cookie: cookieHeader, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(deadlineMs) });
      assert.equal(wrongOriginWrite.status, 403);
    }

  const desktopLearning = modules.desktop.createLearningRest({ baseUrl: () => baseUrl, ticket: () => desktopAuth.ticket, proxy: desktopProxy });
  const mobileLearning = modules.desktop.createLearningRest({ baseUrl: () => baseUrl, ticket: () => mobileAuth.ticket, proxy: (opts) => mobileBridge.httpProxy(opts) });
  assert.equal((await desktopLearning.deleteNode(manifest.profile, manifest.learning.desktopNodeId)).ok, true);
  assert.equal((await mobileLearning.deleteNode(manifest.profile, manifest.learning.mobileNodeId)).ok, true);
  await assert.rejects(() => desktopProxy({ baseUrl, path: '/api/learning/node', method: 'DELETE', params: { profile: manifest.profile }, body: { id: 'compat-unknown-node-id' } }), /404/);
  const afterIds = new Set(((await desktopProxy({ baseUrl, path: '/api/learning/graph', method: 'GET', params: { profile: manifest.profile } }))?.nodes ?? []).map((n) => n?.id));
  assert.equal(afterIds.has(manifest.learning.desktopNodeId) || afterIds.has(manifest.learning.mobileNodeId), false);

    const desktopAuto = modules.desktop.createAutomationRestClient({ baseUrl, ticket: desktopAuth.ticket, proxy: desktopProxy });
    const models = await desktopAuto.readOptions('model', manifest.profile);
    assert.ok(models.length >= 2);
    const probeJobName = `compat-1d-probe-${crypto.randomBytes(4).toString('hex')}`;
    const cronOpts = { no_agent: true, script: manifest.cron.noAgentScript };
    const jobId = await desktopAuto.save({ profile: manifest.profile, name: probeJobName, prompt: 'compat probe initial', deliver: 'local', schedule: '0 4 * * *', continuity: false, paused: true, options: cronOpts });
    assert.ok(jobId);
    cleanup.cronJobIds.push(jobId);
    const listedJob = ((await desktopProxy({ baseUrl, path: '/api/cron/jobs', method: 'GET', params: { profile: manifest.profile } }))?.jobs ?? []).find((j) => (j?.id ?? j?.job_id) === jobId);
    assert.ok(listedJob && listedJob.paused === true, 'Created probe cron job must remain paused');

    if (version !== 'v0.22.5') {
      await assert.rejects(() => desktopProxy({ baseUrl, path: `/api/cron/jobs/${encodeURIComponent(jobId)}`, method: 'PUT', params: { profile: manifest.profile }, body: { updates: { continuity: true } } }), /400/);
    }
    assert.equal(
      await desktopAuto.save(
        { profile: manifest.profile, name: probeJobName, prompt: 'compat probe updated', deliver: 'local', schedule: '0 4 * * *', continuity: true, paused: true, options: cronOpts },
        { jobId, profile: manifest.profile, name: probeJobName, promptFull: 'compat probe initial', deliver: 'local', schedule: '0 4 * * *', repeat: null, continuity: false, enabled: false, options: cronOpts },
      ),
      jobId,
    );
    if (mode === 'offline') assert.ok((await desktopAuto.runJob(jobId, manifest.profile))?.last_run_at);

    if (manifest.rename) {
      await assert.rejects(() => desktopProxy({ baseUrl, path: '/api/fs/rename', method: 'POST', params: { profile: manifest.profile }, body: { path: manifest.rename.sourcePath, new_path: 'workspace/bad.txt' } }), /422/);
      const renamed = await desktopProxy({ baseUrl, path: '/api/fs/rename', method: 'POST', params: { profile: manifest.profile }, body: { path: manifest.rename.sourcePath, name: manifest.rename.targetName } });
      assert.equal(renamed.ok, true);
      cleanup.renames.push({ currentPath: renamed.path, origName: path.posix.basename(manifest.rename.sourcePath), origPath: manifest.rename.sourcePath });
      await assert.rejects(() => desktopProxy({ baseUrl, path: '/api/fs/rename', method: 'POST', params: { profile: manifest.profile }, body: { path: renamed.path, name: manifest.rename.conflictName } }), /409/);
    }

    if (manifest.memoryPending) {
      await desktopProxy({ baseUrl, path: `/api/memory/pending/${encodeURIComponent(manifest.memoryPending.approveId)}/approve`, method: 'POST' });
      await desktopProxy({ baseUrl, path: `/api/memory/pending/${encodeURIComponent(manifest.memoryPending.discardId)}/discard`, method: 'POST' });
      const remainingIds = new Set(((await desktopProxy({ baseUrl, path: '/api/memory/pending', method: 'GET' }))?.items ?? []).map((it) => it?.id));
      assert.equal(remainingIds.has(manifest.memoryPending.approveId), false);
      assert.equal(remainingIds.has(manifest.memoryPending.discardId), false);
      await assert.rejects(() => desktopProxy({ baseUrl, path: '/api/memory/pending/missing-id/approve', method: 'POST' }), /404/);
      await assert.rejects(() => desktopProxy({ baseUrl, path: '/api/skills/toggle', method: 'PUT', body: { name: manifest.revokedSkillName, enabled: true } }), /409/);
      await assert.rejects(() => desktopProxy({ baseUrl, path: '/api/skills/hub/search', method: 'GET', params: { source: 'skills.sh' } }), /400/);
    }

    const streaming = version !== 'v0.22.5' ? await runStreamingRangeChecks({ baseUrl, cookieHeader, deadlineMs, mode, cleanup }) : null;
    if (injectFailureAfterWrite) throw new Error('Injected mid-probe failure to verify finally cleanup');

    const aggDup = modules.core.aggregateMultiGatewaySnapshots([
      { gatewayId: 'gw-direct', name: 'A', url: baseUrl, installId: desktopAuth.installId, fingerprint: 'fp-host-a', connected: true, routeKind: 'direct', profiles: [], sessions: [], groups: [] },
      { gatewayId: 'gw-relay', name: 'A-relay', url: 'https://inst_dup.relay.hermes.internal', installId: desktopAuth.installId, fingerprint: 'fp-host-a', connected: true, routeKind: 'relay', profiles: [], sessions: [], groups: [] },
    ]);
    assert.equal(aggDup.effectiveGatewayCount, 1);
    assert.equal(aggDup.collisions[0]?.kind, 'duplicate-gateway');
    const aggClone = modules.core.aggregateMultiGatewaySnapshots([
      { gatewayId: 'gw-a', name: 'A', url: baseUrl, installId: desktopAuth.installId, fingerprint: 'fp-host-a', connected: true, routeKind: 'direct', profiles: [], sessions: [], groups: [] },
      { gatewayId: 'gw-b', name: 'B', url: 'https://inst_clone.relay.hermes.internal', installId: desktopAuth.installId, fingerprint: 'fp-host-b', connected: true, routeKind: 'relay', profiles: [], sessions: [], groups: [] },
    ]);
    assert.equal(aggClone.effectiveGatewayCount, 2);
    assert.equal(aggClone.collisions[0]?.kind, 'clone-collision');

    const mintFreshWsTicket = async () => {
      const r = await fetch(`${baseUrl}/api/auth/ws-ticket`, { method: 'POST', headers: { origin, cookie: cookieHeader, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(deadlineMs) });
      assert.equal(r.status, 200);
      return (await r.json()).ticket;
    };
    const wsResult = await runWsContractChecks({
      baseUrl, ticket: desktopAuth.ticket, mintFreshWsTicket, version, deadlineMs,
      resume: manifest.resume, onEmitGapEvents, createResume: modules.desktop.createRelaySessionResumeCoordinator,
    });
    const statusSnapshot = {
      rawVersion, versionSource: desktopAuth.versionSource ?? 'status', installId: desktopAuth.installId, statusVerified, statusMetadata,
      readyCapabilities: {
        replayEpoch: wsResult.readyPayload?.replay_epoch ?? null, replayPaging: wsResult.readyPayload?.replay_paging === true,
        resumedHandshake: wsResult.readyPayload?.resumed_handshake === true, replySurface: wsResult.readyPayload?.reply_surface === true,
        hudOrigin: wsResult.readyPayload?.hud_origin === true, heartbeat: wsResult.readyPayload?.heartbeat === true,
        changeEvents: wsResult.readyPayload?.change_events === true, sessionAuthority: wsResult.readyPayload?.session_authority === true,
      },
    };
    probeResult = { version, ok: true, statusSnapshot, installIdPresent: Boolean(desktopAuth.installId && mobileAuth.installId), modelCount: models.length, wsReadyKeys: wsResult.readyKeyCount, resumedSeqs: wsResult.resumedSeqs, streaming };
  } catch (err) {
    primaryError = err instanceof Error ? err : new Error(String(err));
  } finally {
    const origin = new URL(baseUrl).origin;
    const cookieHeader = jar.getCookieForOrigin(origin);
    for (const id of cleanup.cronJobIds) {
      try { await desktopProxy({ baseUrl, path: `/api/cron/jobs/${encodeURIComponent(id)}`, method: 'DELETE', params: { profile: manifest.profile } }); }
      catch (err) { cleanupErrors.push(`cron-delete:${id}:${err instanceof Error ? err.message : String(err)}`); }
    }
    if (cleanup.cronJobIds.length > 0) {
      try {
        const remainingJobs = new Set(((await desktopProxy({ baseUrl, path: '/api/cron/jobs', method: 'GET', params: { profile: manifest.profile } }))?.jobs ?? []).map((j) => j?.id ?? j?.job_id));
        for (const id of cleanup.cronJobIds) if (remainingJobs.has(id)) cleanupErrors.push(`cron-still-present:${id}`);
      } catch (err) { cleanupErrors.push(`cron-verify:${err instanceof Error ? err.message : String(err)}`); }
    }
    for (const file of cleanup.uploadedFiles) {
      try {
        const delRes = await fetch(`${baseUrl}/api/files`, { method: 'DELETE', headers: { origin, cookie: cookieHeader, 'content-type': 'application/json' }, body: JSON.stringify({ path: file.path }), signal: AbortSignal.timeout(deadlineMs) });
        if (!delRes.ok) { cleanupErrors.push(`upload-delete:${file.path}:HTTP ${delRes.status}`); continue; }
        if (file.ticket) {
          const verifyRes = await fetch(`${baseUrl}/api/files/stream?${new URLSearchParams({ path: file.path, ticket: file.ticket })}`, { signal: AbortSignal.timeout(deadlineMs) });
          if (verifyRes.ok) cleanupErrors.push(`upload-still-present:${file.path}`);
        }
      } catch (err) { cleanupErrors.push(`upload-delete:${file.path}:${err instanceof Error ? err.message : String(err)}`); }
    }
    for (const ren of cleanup.renames) {
      try {
        await desktopProxy({ baseUrl, path: '/api/fs/rename', method: 'POST', params: { profile: manifest.profile }, body: { path: ren.currentPath, name: ren.origName } });
        const entries = new Set(((await desktopProxy({ baseUrl, path: '/api/fs/list', method: 'GET', params: { profile: manifest.profile } }))?.entries ?? []).map((e) => e?.path));
        if (!entries.has(ren.origPath) || entries.has(ren.currentPath)) cleanupErrors.push(`rename-restore-mismatch:${ren.origPath}`);
      } catch (err) { cleanupErrors.push(`rename-restore:${ren.origPath}:${err instanceof Error ? err.message : String(err)}`); }
    }
    jar.restore();
  }
  if (primaryError && cleanupErrors.length > 0) throw new Error(`${primaryError.message}; cleanup errors: ${cleanupErrors.join('; ')}`);
  if (primaryError) throw primaryError;
  if (cleanupErrors.length > 0) throw new Error(`Cleanup failed: ${cleanupErrors.join('; ')}`);
  return probeResult;
}

function rawHttpRequest(targetUrl, rawPath, method = 'GET', timeoutMs = 10_000) {
  const u = new URL(targetUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method, path: rawPath, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => req.destroy(new Error(`Request timeout on ${rawPath}`)));
    req.on('error', reject);
    req.end();
  });
}

function rawWsUpgradeStatus(targetUrl, rawPath, timeoutMs = 10_000) {
  const u = new URL(targetUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: u.hostname, port: u.port, path: rawPath, timeout: timeoutMs,
      headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-key': crypto.randomBytes(16).toString('base64'), 'sec-websocket-version': '13' },
    });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode || 0); });
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolve(101); });
    req.on('timeout', () => req.destroy(new Error(`WS upgrade timeout on ${rawPath}`)));
    req.on('error', reject);
    req.end();
  });
}

export async function runProxyBoundaryProbes({ proxyUrl, getStats, deadlineMs = 10_000 }) {
  const forbiddenPaths = ['/api/plugins/hermes-flux-relay/enroll', '/auth/native/authorize', '/auth/logout', '/api/../etc/passwd'];
  for (const p of forbiddenPaths) {
    const res = await rawHttpRequest(proxyUrl, p, 'GET', deadlineMs);
    assert.equal(res.status, 403, `Forbidden path ${p} must return 403, got ${res.status}`);
  }
  assert.equal(await rawWsUpgradeStatus(proxyUrl, '/api/plugins/kanban/events', deadlineMs), 403);
  assert.equal(getStats().upstreamForbiddenHits, 0, 'Forbidden paths must produce 0 upstream hits');
  const redirRes = await rawHttpRequest(proxyUrl, '/api/compat-probe-redirect', 'GET', deadlineMs);
  assert.equal(redirRes.status, 502, `302 redirect must map to 502, got ${redirRes.status}`);
  assert.equal(getStats().redirectTargetHits, 0, '302 redirect target must receive 0 hits');
  const loginRes = await rawHttpRequest(proxyUrl, '/api/compat-probe-login-id', 'GET', deadlineMs);
  assert.equal(loginRes.status, 200);
  assert.equal(loginRes.headers['x-hermes-login-id'], 'login_1d_ok');
  assert.equal(loginRes.headers['set-cookie'], undefined, 'Proxy must strip upstream Set-Cookie');
  return { forbiddenBlockedCount: forbiddenPaths.length + 1, upstreamForbiddenHits: getStats().upstreamForbiddenHits, redirectTargetHits: getStats().redirectTargetHits, loginIdPassthrough: true, leakedSetCookies: 0 };
}
