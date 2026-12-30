/**
 * Offline 3-version Hermes Agent compatibility matrix contract & integration suite (OFF-1D-01..OFF-1D-10).
 * Runs deterministically on Linux & Windows CI with zero VPS SSH, zero external network, and zero skips.
 * (scripts/__tests__/compat-matrix-3ver.test.mjs)
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_FLUX_ROOT, EXIT_CODES, parseMatrixConfig, sanitizeErrorText, sanitizeMatrixReport } from '../e2e/compat-matrix/config.mjs';
import { startMock3VerGateway, startMockProxyAndHitCounter } from '../e2e/compat-matrix/mock-3ver-gateways.mjs';
import { startMockRelayBinaryPeer } from '../e2e/compat-matrix/mock-relay-peer.mjs';
import { buildMultipartWavPayload, createDeterministicWav, loadClientModules, runProxyBoundaryProbes, runVersionProbes } from '../e2e/compat-matrix/probes.mjs';
import { runCapabilityStoreChecks } from '../e2e/compat-matrix/relay-session.mjs';
import { runCompatMatrix } from '../e2e/compat-matrix-runner.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RUNNER_PATH = path.join(REPO_ROOT, 'scripts/e2e/compat-matrix-runner.mjs');

function runRunnerCliAsync(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUNNER_PATH, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.once('error', reject);
    child.once('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}

function makeTempDir(prefix) {
  const base = process.env.COMPAT_MATRIX_TMP_DIR || (process.platform === 'win32' && fs.existsSync('D:\\') ? path.join('D:\\', 'tmp') : os.tmpdir());
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

async function getClosedLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer(); srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
  });
}

let cachedModules = null;
async function getModules() {
  if (!cachedModules) cachedModules = await loadClientModules(REPO_ROOT, { require1b: false });
  return cachedModules;
}

// Mirrors exact 1B GatewayCapabilityStore semantics (capabilities.ts:583-585,627-634,1029-1038)
function createCapabilityStoreDouble() {
  const state = new Map();
  let nextInv = 1;
  const freshProfile = (id, prev, ctx = {}) => {
    const transportKind = ctx.transportKind ?? prev?.transportKind ?? 'direct-remote';
    return {
      gatewayId: id, clientInstanceId: ctx.clientInstanceId ?? prev?.clientInstanceId ?? 'init',
      socketGeneration: ctx.socketGeneration ?? prev?.socketGeneration ?? 0, invalidationVersion: nextInv++,
      transportKind, rawVersion: ctx.rawVersion !== undefined ? ctx.rawVersion : null, installId: ctx.installId !== undefined ? ctx.installId : null,
      transport: { relayAllowsNativeAuth: transportKind !== 'relay', relayAllowsPluginWs: transportKind !== 'relay', replayPaging: false },
      features: { groupWorkspace: 'unknown' }, negativeCache: {}, byProfile: { default: { fsRename: 'unknown', statusVerified: false } },
    };
  };
  const ensure = (id) => { if (!state.has(id)) state.set(id, freshProfile(id, null)); return state.get(id); };
  const invalidateGateway = (id, _reason, ctx = {}) => { const p = freshProfile(id, ensure(id), ctx); state.set(id, p); return p; };
  const isFenceValid = (f) => {
    const cur = state.get(f.gatewayId);
    return Boolean(cur && cur.invalidationVersion === f.invalidationVersion && cur.clientInstanceId === f.clientInstanceId && cur.socketGeneration === f.socketGeneration && cur.transportKind === f.transportKind);
  };
  return {
    getProfile: (id) => ensure(id),
    getProfileCapabilities: (id, p = 'default') => ensure(id).byProfile[p] ?? { fsRename: 'unknown', statusVerified: false },
    getInvalidationVersion: (id) => ensure(id).invalidationVersion,
    captureWriteFence: (id, profile = 'default') => { const c = ensure(id); return { gatewayId: id, clientInstanceId: c.clientInstanceId, socketGeneration: c.socketGeneration, profile, transportKind: c.transportKind, invalidationVersion: c.invalidationVersion }; },
    isFenceValid,
    invalidateGateway,
    applyStatusSnapshot: (id, snap) => {
      let c = ensure(id);
      const nextVer = snap.rawVersion !== undefined ? snap.rawVersion : c.rawVersion;
      const nextTransport = snap.transportKind ?? c.transportKind;
      const changed = (c.rawVersion && nextVer && c.rawVersion !== nextVer) || c.transportKind !== nextTransport || (snap.socketGeneration !== undefined && c.socketGeneration !== snap.socketGeneration);
      if (changed) c = invalidateGateway(id, c.rawVersion !== nextVer ? 'version-change' : 'transport-switch', { clientInstanceId: snap.clientInstanceId ?? c.clientInstanceId, socketGeneration: snap.socketGeneration ?? c.socketGeneration, transportKind: nextTransport, rawVersion: nextVer, installId: snap.installId ?? c.installId });
      c.rawVersion = nextVer;
      c.byProfile.default = { fsRename: snap.verified === true ? (snap.fsRename === true ? 'supported' : nextVer === '0.22.5' ? 'legacy' : 'unknown') : 'unknown', statusVerified: Boolean(snap.verified) };
      return c;
    },
    applyGatewayReady: (id, ready) => { const c = ensure(id); c.transport.replayPaging = ready.replayPaging === true; return c; },
    recordProbeResult: (fence, update) => {
      if (!isFenceValid(fence)) return false;
      const c = ensure(fence.gatewayId);
      if (!update.ok && update.error?.source === 'gateway') {
        const reason = update.error.detail || update.error.message || 'unsupported';
        c.features[update.capability] = 'unsupported';
        c.negativeCache[update.capability] = reason;
      }
      return true;
    },
  };
}

test('OFF-1D-01: 3-version unauth->auth /api/status, install_id backfill, and MultiGatewayAggregator collisions', async () => {
  const modules = await getModules();
  const authHandler = modules.desktop.ipcHandlers.get('gateway:authenticate');
  for (const version of ['v0.22.5', 'v1.0.7', 'v1.1.2']) {
    const gw = await startMock3VerGateway(version);
    try {
      const unauth = await (await fetch(`${gw.url}/api/status`)).json();
      assert.equal(Object.keys(unauth).length, version === 'v0.22.5' ? 31 : version === 'v1.0.7' ? 11 : 12);
      assert.equal(unauth.install_id, version === 'v0.22.5' ? gw.installId : undefined);
      const authRes = await authHandler({}, { url: gw.url, username: gw.username, password: gw.password });
      assert.equal(authRes.ok, true);
      assert.equal(authRes.installId, gw.installId);

      const dup = modules.core.aggregateMultiGatewaySnapshots([
        { gatewayId: 'g1', name: 'G1', url: gw.url, installId: authRes.installId, fingerprint: 'fp-1', connected: true, routeKind: 'direct', profiles: [], sessions: [], groups: [] },
        { gatewayId: 'g2', name: 'G2', url: 'https://inst_dup.relay.hermes.internal', installId: authRes.installId, fingerprint: 'fp-1', connected: true, routeKind: 'relay', profiles: [], sessions: [], groups: [] },
      ]);
      assert.equal(dup.effectiveGatewayCount, 1);
      assert.equal(dup.collisions[0]?.kind, 'duplicate-gateway');

      const clone = modules.core.aggregateMultiGatewaySnapshots([
        { gatewayId: 'g1', name: 'G1', url: gw.url, installId: authRes.installId, fingerprint: 'fp-1', connected: true, routeKind: 'direct', profiles: [], sessions: [], groups: [] },
        { gatewayId: 'g2', name: 'G2', url: 'https://inst_cln.relay.hermes.internal', installId: authRes.installId, fingerprint: 'fp-2', connected: true, routeKind: 'relay', profiles: [], sessions: [], groups: [] },
      ]);
      assert.equal(clone.effectiveGatewayCount, 2);
      assert.equal(clone.collisions[0]?.kind, 'clone-collision');
    } finally { await gw.close(); }
  }
});

test('OFF-1D-02: real snapshots in Part A/B capability-store (1B negativeCache reason vs features), pool switch, single-version guard & --require-1b', async () => {
  const modules = await getModules();
  const gw112 = await startMock3VerGateway('v1.1.2');
  const gw0225 = await startMock3VerGateway('v0.22.5');
  try {
    const r112 = await runVersionProbes({ version: 'v1.1.2', baseUrl: gw112.url, username: gw112.username, password: gw112.password, modules, fixtures: gw112.fixtures });
    const r0225 = await runVersionProbes({ version: 'v0.22.5', baseUrl: gw0225.url, username: gw0225.username, password: gw0225.password, modules, fixtures: gw0225.fixtures });
    assert.equal(r112.statusSnapshot.rawVersion, '1.1.2');
    assert.equal(r112.statusSnapshot.statusVerified, true);
    assert.equal(r112.statusSnapshot.statusMetadata.fsRename, true);

    const pool = new modules.core.GatewayConnectionPool({
      createClient: (wsUrl) => ({ url: wsUrl, connect() {}, disconnect() {}, onEvent: () => () => {}, onStatusChange: () => () => {}, getSocketGeneration: () => 1, setTicket() {}, setWsOrigin() {} }),
    });
    pool.addGateway({ id: 'gw-switch', name: 'Switch', url: gw112.url, routeKind: 'direct', enabled: true });
    pool.getSlot('gw-switch').ticket = 'stale-ticket';
    pool.getSlot('gw-switch').activeRouteKind = 'direct';

    const store = modules.has1b ? modules.core.createGatewayCapabilityStore() : createCapabilityStoreDouble();
    const capRes = runCapabilityStoreChecks({
      capabilityStore: store, gatewayId: 'gw-switch', v112Snapshot: r112.statusSnapshot, v0225Snapshot: r0225.statusSnapshot,
      triggerTransportSwitch: ({ gatewayId, nextTransportKind, nextSocketGeneration, v112Snapshot }) => {
        pool.updateGatewayConfig(gatewayId, { url: 'https://inst_switch.relay.hermes.internal', routeKind: 'relay' });
        assert.equal(pool.getSlot(gatewayId).ticket, undefined);
        store.applyStatusSnapshot(gatewayId, {
          rawVersion: v112Snapshot.rawVersion, versionSource: v112Snapshot.versionSource, installId: v112Snapshot.installId,
          verified: v112Snapshot.statusVerified, fsRename: v112Snapshot.statusMetadata?.fsRename,
          transportKind: nextTransportKind, clientInstanceId: 'client-part-a', socketGeneration: nextSocketGeneration,
        });
      },
    });
    assert.equal(capRes.partATransportSwitchOk, true);
    assert.equal(capRes.partBVersionOnlyDowngradeOk, true);
    assert.equal(capRes.crossVersionVerified, true);
    assert.equal(capRes.partBFsRename, 'legacy');

    const singleRes = runCapabilityStoreChecks({ capabilityStore: store, gatewayId: 'gw-single', v112Snapshot: r112.statusSnapshot, v0225Snapshot: null });
    assert.equal(singleRes.crossVersionVerified, false);
    assert.equal(singleRes.partBVersionOnlyDowngradeOk, null);
    pool.removeGateway('gw-switch');
  } finally { await gw112.close(); await gw0225.close(); }

  const fixtureRoot = makeTempDir('compat1d-r8-missing-1b-');
  try {
    const coreDist = path.join(fixtureRoot, 'packages/core/dist');
    fs.mkdirSync(coreDist, { recursive: true });
    fs.writeFileSync(path.join(coreDist, 'index.js'), 'export function aggregateMultiGatewaySnapshots(){}\nexport function reduceGatewayEvent(){}\nexport function parseGatewayReadyParams(){}\nexport class HermesGatewayClient{}\nexport class GatewayConnectionPool{}\nexport class RelayTunnelClient{}\nexport function resumeSessionAfterMigration(){}\n', 'utf8');
    const res = await runCompatMatrix(['--mode=offline', '--require-1b', `--flux-root=${fixtureRoot}`], {});
    assert.equal(res.exitCode, EXIT_CODES.CONFIG_ERROR);
    assert.equal(res.report.errorCode, 'MISSING_1B_EXPORTS');
  } finally { fs.rmSync(fixtureRoot, { recursive: true, force: true }); }
});

test('OFF-1D-03: v0.22.5 legacy REST, both ready envelopes, both array & object cron formats, and unrecognized cron shape failure', async () => {
  const modules = await getModules();
  for (const [readyEnvelope, cronListFormat] of [['event', 'object'], ['direct', 'array']]) {
    const gw = await startMock3VerGateway('v0.22.5', { readyEnvelope, cronListFormat });
    try {
      const result = await runVersionProbes({ version: 'v0.22.5', baseUrl: gw.url, username: gw.username, password: gw.password, modules, fixtures: gw.fixtures });
      assert.equal(result.ok, true);
      assert.equal(result.wsReadyKeys, 4);
      assert.equal(gw.getState().cronJobCount, 0);
      assert.deepEqual(gw.getState().learningNodeIds, ['memory:memory:0:unrelated-first']);
    } finally { await gw.close(); }
  }
  const gwBadCron = await startMock3VerGateway('v0.22.5', { cronListFormat: 'invalid' });
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v0.22.5', baseUrl: gwBadCron.url, username: gwBadCron.username, password: gwBadCron.password, modules, fixtures: gwBadCron.fixtures }), /Unrecognized \/api\/cron\/jobs response shape/);
  } finally { await gwBadCron.close(); }
});

test('OFF-1D-04: v1.0.7 parent-scoped /api/fs/list, continuity strip, rename restore, and 0-write upfront manifest/script guards', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v1.0.7');
  try {
    const login = await fetch(`${gw.url}/auth/password-login`, { method: 'POST', headers: { origin: gw.url, 'content-type': 'application/json' }, body: JSON.stringify({ username: gw.username, password: gw.password }) });
    const cookie = login.headers.getSetCookie()[0].split(';')[0];
    assert.equal((await fetch(`${gw.url}/api/fs/list?profile=default`, { headers: { cookie } })).status, 422);
    const listEntries = (await (await fetch(`${gw.url}/api/fs/list?profile=default&path=/workspace`, { headers: { cookie } })).json()).entries;
    assert.equal(listEntries.some((e) => e.path.includes('/nested/')), false);

    const result = await runVersionProbes({ version: 'v1.0.7', baseUrl: gw.url, username: gw.username, password: gw.password, modules, fixtures: gw.fixtures });
    assert.equal(result.ok, true);
    const st = gw.getState();
    assert.equal(st.cronJobCount, 0);
    assert.equal(st.uploadCount, 0);
    assert.deepEqual(st.learningNodeIds, ['memory:memory:0:unrelated-first']);
    assert.ok(st.fsPaths.includes('/workspace/unrelated-first.txt') && st.fsPaths.includes('/workspace/src-desktop.txt'));
    assert.equal(st.fsPaths.includes('/workspace/dst-desktop.txt'), false);
    assert.ok(st.cronPutLog.some((p) => Object.prototype.hasOwnProperty.call(p.updates, 'continuity')));
    assert.ok(st.cronPutLog.some((p) => p.updates.prompt === 'compat probe updated' && !Object.prototype.hasOwnProperty.call(p.updates, 'continuity')));
  } finally { await gw.close(); }

  const gwGuard = await startMock3VerGateway('v1.0.7');
  try {
    const before = gwGuard.getState();
    const badScript = await runCompatMatrix(['--mode=live', '--versions=v1.0.7'], {
      COMPAT_MATRIX_URL_V107: gwGuard.url, COMPAT_MATRIX_PASS_V107: gwGuard.password,
      COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.0.7': { ...gwGuard.fixtures, cron: { noAgentScript: '  ' } } }),
    });
    assert.equal(badScript.exitCode, EXIT_CODES.CONFIG_ERROR);
    assert.deepEqual(gwGuard.getState(), before, 'Invalid script must produce 0 writes');

    const noManifestLive = await runCompatMatrix(['--mode=live', '--versions=v1.0.7'], { COMPAT_MATRIX_URL_V107: gwGuard.url, COMPAT_MATRIX_PASS_V107: gwGuard.password });
    assert.equal(noManifestLive.exitCode, EXIT_CODES.CONFIG_ERROR);
    assert.deepEqual(gwGuard.getState(), before, 'Missing live manifest must produce 0 writes');
  } finally { await gwGuard.close(); }
});

test('OFF-1D-05: live-mode manifest-only writes (sentinels preserved), missing producer 0-write, and extension-agnostic upload cleanup verification', async () => {
  const modules = await getModules();
  // Live-mode guard: unrelated records literally named 'compat-unknown-node-id' & 'missing-id' MUST survive!
  const gwLive = await startMock3VerGateway('v1.1.2', { seedCollisionSentinels: true, cronListFormat: 'array' });
  try {
    const res = await runVersionProbes({ version: 'v1.1.2', baseUrl: gwLive.url, username: gwLive.username, password: gwLive.password, modules, mode: 'live', fixtures: gwLive.fixtures });
    assert.equal(res.ok, true);
    assert.deepEqual(res.resumedSeqs, [1, 2, 3]);
    const st = gwLive.getState();
    assert.ok(st.learningNodeIds.includes('compat-unknown-node-id'), 'Live mode must never mutate compat-unknown-node-id');
    assert.ok(st.pendingMemoryIds.includes('missing-id'), 'Live mode must never mutate missing-id');
    assert.equal(st.cronJobCount, 0);
    assert.equal(st.uploadCount, 0);
  } finally { await gwLive.close(); }

  // Missing gapEventsUrl / revokedSkillName / userinfo gapEventsUrl -> exit 2 BEFORE any writes!
  const gwZero = await startMock3VerGateway('v1.1.2');
  try {
    const before = gwZero.getState();
    for (const badFix of [
      { ...gwZero.fixtures, resume: { sessionId: 'sess-resume-1' } },
      { ...gwZero.fixtures, revokedSkillName: '' },
      { ...gwZero.fixtures, resume: { sessionId: 'sess-resume-1', gapEventsUrl: 'http://u:Secret99@127.0.0.1:9999/emit' } },
    ]) {
      const r = await runCompatMatrix(['--mode=live', '--versions=v1.1.2'], {
        COMPAT_MATRIX_URL_V112: gwZero.url, COMPAT_MATRIX_PASS_V112: gwZero.password,
        COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': badFix }),
      });
      assert.equal(r.exitCode, EXIT_CODES.CONFIG_ERROR);
      assert.equal((r.error || '').includes('Secret99'), false);
    }
    assert.deepEqual(gwZero.getState(), before, 'Upfront manifest errors must perform 0 writes');
  } finally { await gwZero.close(); }

  // Extension-agnostic upload deletion checks: silent-keep -> FAIL; stat 500/403 -> FAIL; ticket-failure -> still verified!
  const gwKeep = await startMock3VerGateway('v1.1.2', { silentKeepUploadedFile: true });
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwKeep.url, username: gwKeep.username, password: gwKeep.password, modules, fixtures: gwKeep.fixtures }), /upload-still-present/);
  } finally { await gwKeep.close(); }

  for (const statCode of [500, 403]) {
    const gwStat = await startMock3VerGateway('v1.1.2', { failFsStatStatus: statCode });
    try {
      await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwStat.url, username: gwStat.username, password: gwStat.password, modules, fixtures: gwStat.fixtures }), new RegExp(`upload-verify-failed.*HTTP ${statCode}`));
    } finally { await gwStat.close(); }
  }

  const gwNoTkt = await startMock3VerGateway('v1.1.2', { silentKeepUploadedFile: true });
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwNoTkt.url, username: gwNoTkt.username, password: gwNoTkt.password, modules, fixtures: gwNoTkt.fixtures, injectTicketFailure: true }), /Injected ticket failure.*upload-still-present/);
  } finally { await gwNoTkt.close(); }

  const gwBothFail = await startMock3VerGateway('v1.1.2', { failFileDelete: true });
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwBothFail.url, username: gwBothFail.username, password: gwBothFail.password, modules, fixtures: gwBothFail.fixtures, injectFailureAfterWrite: true }), /Injected mid-probe failure.*cleanup errors:.*upload-delete/);
  } finally { await gwBothFail.close(); }
});

test('OFF-1D-06: v1.1.2 .wav Range 206/416, matched-query ticket enforcement, .bin stream 415, and ManagedFileDelete JSON body', async () => {
  const gw = await startMock3VerGateway('v1.1.2');
  try {
    const login = await fetch(`${gw.url}/auth/password-login`, { method: 'POST', headers: { origin: gw.url, 'content-type': 'application/json' }, body: JSON.stringify({ username: gw.username, password: gw.password }) });
    const cookie = login.headers.getSetCookie()[0].split(';')[0];
    const wav = createDeterministicWav(64 * 1024);
    const part = buildMultipartWavPayload(wav.bytes, 'file', 'clip.wav');
    const { path: storedPath } = await (await fetch(`${gw.url}/api/chat/file-upload`, { method: 'POST', headers: { origin: gw.url, cookie, 'content-type': part.contentType }, body: part.body })).json();
    const { ticket } = await (await fetch(`${gw.url}/api/files/ticket`, { method: 'POST', headers: { origin: gw.url, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ route: 'stream', path: storedPath }) })).json();

    assert.equal((await fetch(`${gw.url}/api/files/stream?${new URLSearchParams({ path: storedPath, ticket, profile: 'extra' })}`)).status, 403);
    const streamUrl = `${gw.url}/api/files/stream?${new URLSearchParams({ path: storedPath, ticket })}`;
    const p1 = await fetch(streamUrl, { headers: { range: 'bytes=0-32767' } });
    const p2 = await fetch(streamUrl, { headers: { range: `bytes=32768-${wav.bytes.length - 1}` } });
    assert.equal(p1.status, 206);
    assert.equal(p2.status, 206);
    assert.equal(crypto.createHash('sha256').update(Buffer.concat([Buffer.from(await p1.arrayBuffer()), Buffer.from(await p2.arrayBuffer())])).digest('hex'), wav.sha256);
    assert.equal((await fetch(streamUrl, { headers: { range: 'bytes=999999-1000000' } })).status, 416);

    assert.equal((await fetch(`${gw.url}/api/files?${new URLSearchParams({ path: storedPath })}`, { method: 'DELETE', headers: { origin: gw.url, cookie } })).status, 422);
    assert.equal((await fetch(`${gw.url}/api/files`, { method: 'DELETE', headers: { origin: gw.url, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ path: storedPath }) })).status, 200);
    assert.equal((await fetch(`${gw.url}/api/fs/stat?${new URLSearchParams({ path: storedPath })}`, { headers: { cookie } })).status, 404);

    const binPart = buildMultipartWavPayload(new Uint8Array([9, 8, 7, 6]), 'file', 'raw.bin');
    const { path: binPath } = await (await fetch(`${gw.url}/api/chat/file-upload`, { method: 'POST', headers: { origin: gw.url, cookie, 'content-type': binPart.contentType }, body: binPart.body })).json();
    const { ticket: binTkt } = await (await fetch(`${gw.url}/api/files/ticket`, { method: 'POST', headers: { origin: gw.url, cookie, 'content-type': 'application/json' }, body: JSON.stringify({ route: 'stream', path: binPath }) })).json();
    assert.equal((await fetch(`${gw.url}/api/files/stream?${new URLSearchParams({ path: binPath, ticket: binTkt })}`)).status, 415);
  } finally { await gw.close(); }
});

test('OFF-1D-07: injectable mock proxy boundary probes pass on strict proxy and fail on faulty proxy', async () => {
  const strictProxy = await startMockProxyAndHitCounter();
  try {
    const res = await runProxyBoundaryProbes({ proxyUrl: strictProxy.proxyUrl, getStats: strictProxy.getStats });
    assert.equal(res.redirectTargetHits, 0);
    assert.equal(res.leakedSetCookies, 0);
  } finally { await strictProxy.close(); }
  const leaky = await startMockProxyAndHitCounter({ leakSetCookie: true });
  try { await assert.rejects(() => runProxyBoundaryProbes({ proxyUrl: leaky.proxyUrl, getStats: leaky.getStats }), /strip upstream Set-Cookie/); } finally { await leaky.close(); }
  const follow = await startMockProxyAndHitCounter({ followRedirect: true });
  try {
    await assert.rejects(() => runProxyBoundaryProbes({ proxyUrl: follow.proxyUrl, getStats: follow.getStats }), /302 redirect must map to 502/);
    assert.ok(follow.getStats().redirectTargetHits > 0);
  } finally { await follow.close(); }
});

test('OFF-1D-08: passing binary-peer dual-path (exit 0), WsOpenAck 403, distinct POP ticket enforcement & dual-path preflight abort', async () => {
  const leakyForbidden = await startMockProxyAndHitCounter({ allowForbiddenPath: true });
  try {
    await assert.rejects(() => runProxyBoundaryProbes({ proxyUrl: leakyForbidden.proxyUrl, getStats: leakyForbidden.getStats }), /Forbidden path.*must return 403/);
    assert.ok(leakyForbidden.getStats().upstreamForbiddenHits > 0);
  } finally { await leakyForbidden.close(); }

  const { core } = await getModules();
  const clientKp = await core.generateX25519KeyPairRaw();
  const gwKp = await core.generateX25519KeyPairRaw();
  const gw = await startMock3VerGateway('v1.1.2');
  const peer = await startMockRelayBinaryPeer({ core, upstreamUrl: gw.url, instanceId: 'inst_dual_pass', clientKp, gwKp });
  const tmpDir = makeTempDir('compat1d-r8-relay-');
  const fakeSidecar = path.join(tmpDir, 'sidecar.bin');
  fs.writeFileSync(fakeSidecar, 'stub', 'utf8');
  const baseKeys = { instanceId: 'inst_dual_pass', clientPrivKeyHex: Buffer.from(clientKp.privateKeyRaw).toString('hex'), clientPubKeyHex: Buffer.from(clientKp.publicKeyRaw).toString('hex'), gwPubKeyHex: Buffer.from(gwKp.publicKeyRaw).toString('hex') };
  try {
    // 1. Passing end-to-end dual-path over real loopback binary-peer POP (with bound scriptsDir + noAgentScriptPath) -> exit 0
    const sessionJson = JSON.stringify({ 'v1.1.2': { ...baseKeys, ticketMintUrl: peer.ticketMintUrl } });
    const boundFixtures = { ...gw.fixtures, cron: { scriptsDir: '/scripts', noAgentScript: 'compat-noop.sh', noAgentScriptPath: '/scripts/compat-noop.sh' } };
    const dualRes = await runCompatMatrix(
      ['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${peer.popWsUrl}`],
      { COMPAT_MATRIX_URL_V112: gw.url, COMPAT_MATRIX_PASS_V112: gw.password, COMPAT_MATRIX_RELAY_SESSION_JSON: sessionJson, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': boundFixtures }) },
    );
    assert.equal(dualRes.exitCode, EXIT_CODES.OK);
    assert.equal(dualRes.report.checks[0].direct.ok && dualRes.report.checks[0].relay.ok, true);
    assert.equal(dualRes.report.checks[0].relay.popMintCount, 2);
    assert.equal(dualRes.report.checks[0].relay.wsMintCount, 2);
    assert.deepEqual(dualRes.report.checks[0].relay.resumedSeqs, [3, 4, 5]);
    const peerStats = peer.getStats();
    assert.ok(peerStats.recordedHttpRequests.every((r) => r.path.startsWith('/') && !r.path.startsWith('http')));
    assert.equal(peerStats.recordedHttpRequests.find((r) => r.path === '/auth/password-login')?.method, 'POST');

    // 2. WsOpenAck 403 frame decode + non-open check
    const mintRes = await (await fetch(peer.ticketMintUrl, { method: 'POST' })).json();
    const rejClient = new core.RelayTunnelClient({ instanceId: 'inst_dual_pass', popWsUrl: peer.popWsUrl, popTicket: new Uint8Array(Buffer.from(mintRes.popTicketHex, 'hex')), clientPrivKey: clientKp.privateKeyRaw, clientPubKey: clientKp.publicKeyRaw, gwPubKey: gwKp.publicKeyRaw });
    try {
      const sock = rejClient.openRpcSocket('/api/plugins/kanban/events', '');
      let opened = false; let errored = false;
      await new Promise((resolve) => { sock.onopen = () => { opened = true; }; sock.onerror = () => { errored = true; }; sock.onclose = () => resolve(); });
      assert.equal(opened, false);
      assert.equal(errored, true);
      assert.ok(peer.getStats().observedRejectedAcks.includes(403));
    } finally { rejClient.dispose(); }

    // 3. Single static POP ticket (exit 2) & duplicate minted POP ticket on reconnect (exit 1) & direct preflight aborting Relay
    const gw2 = await startMock3VerGateway('v1.1.2');
    const dupPeer = await startMockRelayBinaryPeer({ core, upstreamUrl: gw2.url, instanceId: 'inst_dual_pass', clientKp, gwKp, duplicateMintedTicket: true });
    try {
      const env2 = { COMPAT_MATRIX_URL_V112: gw2.url, COMPAT_MATRIX_PASS_V112: gw2.password, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gw2.fixtures }) };
      const singleTkt = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${dupPeer.popWsUrl}`], { ...env2, COMPAT_MATRIX_RELAY_SESSION_JSON: JSON.stringify({ 'v1.1.2': { ...baseKeys, popTicketHex: '01020304' } }) });
      assert.equal(singleTkt.exitCode, EXIT_CODES.CONFIG_ERROR);
      assert.equal(singleTkt.report.errorCode, 'INSUFFICIENT_POP_TICKETS');

      const preflightAbort = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${dupPeer.popWsUrl}`], {
        COMPAT_MATRIX_URL_V112: gw2.url, COMPAT_MATRIX_PASS_V112: gw2.password,
        COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': { ...gw2.fixtures, learning: { desktopNodeId: 'missing-1', mobileNodeId: 'missing-2' } } }),
        COMPAT_MATRIX_RELAY_SESSION_JSON: JSON.stringify({ 'v1.1.2': { ...baseKeys, ticketMintUrl: dupPeer.ticketMintUrl } }),
      });
      assert.equal(preflightAbort.exitCode, EXIT_CODES.PROBE_FAIL);
      assert.equal(preflightAbort.report.checks[0].relay.errorInfo.code, 'PREFLIGHT_ABORTED');
      assert.equal(gw2.getState().gapEmitCount, 0);
      assert.equal(dupPeer.getStats().tunnelConnections, 0);

      // R4-P1-2: same-name-different-dir, missing scriptsDir, out-of-root & mismatched paths exit 2 upfront; missing/dir script fail preflight (0 writes across direct & relay)
      const beforeScript = gw2.getState();
      for (const badCron of [
        { noAgentScript: '/workspace/nested/other.txt' },
        { scriptsDir: '/', noAgentScript: '/workspace/nested/other.txt' },
        { scriptsDir: '/scripts', noAgentScript: 'other.txt', noAgentScriptPath: '/workspace/nested/other.txt' },
        { noAgentScript: 'other.txt', noAgentScriptPath: '/workspace/nested/other.txt' },
        { scriptsDir: '/scripts', noAgentScript: '/workspace/nested/other.txt' },
        { scriptsDir: '/scripts', noAgentScript: 'compat-missing.sh', noAgentScriptPath: '/scripts/compat-noop.sh' },
      ]) {
        const badCfg = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${dupPeer.popWsUrl}`], {
          COMPAT_MATRIX_URL_V112: gw2.url, COMPAT_MATRIX_PASS_V112: gw2.password,
          COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': { ...gw2.fixtures, cron: badCron } }),
          COMPAT_MATRIX_RELAY_SESSION_JSON: JSON.stringify({ 'v1.1.2': { ...baseKeys, ticketMintUrl: dupPeer.ticketMintUrl } }),
        });
        assert.equal(badCfg.exitCode, EXIT_CODES.CONFIG_ERROR);
        assert.equal(badCfg.report.errorCode, 'INVALID_FIXTURE_MANIFEST');
      }
      for (const badScriptName of ['compat-missing.sh', '/scripts/compat-dir']) {
        const scriptAbort = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${dupPeer.popWsUrl}`], {
          COMPAT_MATRIX_URL_V112: gw2.url, COMPAT_MATRIX_PASS_V112: gw2.password,
          COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': { ...gw2.fixtures, cron: { scriptsDir: '/scripts', noAgentScript: badScriptName } } }),
          COMPAT_MATRIX_RELAY_SESSION_JSON: JSON.stringify({ 'v1.1.2': { ...baseKeys, ticketMintUrl: dupPeer.ticketMintUrl } }),
        });
        assert.equal(scriptAbort.exitCode, EXIT_CODES.PROBE_FAIL);
        assert.equal(scriptAbort.report.checks[0].direct.errorInfo.code, 'FIXTURE_MISMATCH');
        assert.equal(scriptAbort.report.checks[0].relay.errorInfo.code, 'PREFLIGHT_ABORTED');
      }
      assert.deepEqual(gw2.getState(), beforeScript, 'Invalid/missing/dir script must produce 0 writes on direct & relay');
      assert.equal(dupPeer.getStats().tunnelConnections, 0);

      // R4-P1-1 & R4-P1-2: /api/fs/list 500, read timeout, and untyped {} /api/fs/stat all skip Relay (0 tunnels, 0 gap events, 0 writes)
      for (const [gwOpts, expectedCode, expectedRelayCode, runOpts] of [
        [{ failFsListStatus: 500 }, 'HTTP_500', 'DIRECT_FAILED_SKIPPED', {}],
        [{ hangFsList: true }, 'TIMEOUT', 'DIRECT_FAILED_SKIPPED', { deadlineMs: 120 }],
        [{ untypedScriptStat: true }, 'FIXTURE_MISMATCH', 'PREFLIGHT_ABORTED', {}],
      ]) {
        const gwErr = await startMock3VerGateway('v1.1.2', gwOpts);
        const errPeer = await startMockRelayBinaryPeer({ core, upstreamUrl: gwErr.url, instanceId: 'inst_dual_pass', clientKp, gwKp });
        try {
          const beforeErr = gwErr.getState();
          const errRun = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${errPeer.popWsUrl}`], {
            COMPAT_MATRIX_URL_V112: gwErr.url, COMPAT_MATRIX_PASS_V112: gwErr.password,
            COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gwErr.fixtures }),
            COMPAT_MATRIX_RELAY_SESSION_JSON: JSON.stringify({ 'v1.1.2': { ...baseKeys, ticketMintUrl: errPeer.ticketMintUrl } }),
          }, runOpts);
          assert.equal(errRun.exitCode, EXIT_CODES.PROBE_FAIL);
          assert.equal(errRun.report.checks[0].direct.errorInfo.code, expectedCode);
          assert.equal(errRun.report.checks[0].relay.errorInfo.code, expectedRelayCode);
          assert.equal(errPeer.getStats().tunnelConnections, 0);
          assert.deepEqual(gwErr.getState(), beforeErr);
        } finally { await errPeer.close(); await gwErr.close(); }
      }

      const dupMinted = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${dupPeer.popWsUrl}`], { ...env2, COMPAT_MATRIX_RELAY_SESSION_JSON: JSON.stringify({ 'v1.1.2': { ...baseKeys, ticketMintUrl: dupPeer.ticketMintUrl } }) });
      assert.equal(dupMinted.exitCode, EXIT_CODES.PROBE_FAIL);
      assert.equal(dupMinted.report.checks[0].relay.ok, false);
    } finally { await dupPeer.close(); await gw2.close(); }

    // 4. Refusing POP exits 1 (never falling back to direct)
    const gw3 = await startMock3VerGateway('v1.1.2');
    try {
      const refusedPop = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=ws://127.0.0.1:${await getClosedLoopbackPort()}`], {
        COMPAT_MATRIX_URL_V112: gw3.url, COMPAT_MATRIX_PASS_V112: gw3.password, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gw3.fixtures }),
        COMPAT_MATRIX_RELAY_SESSION_JSON: JSON.stringify({ 'v1.1.2': { ...baseKeys, popTickets: ['01020304', '05060708'] } }),
      });
      assert.equal(refusedPop.exitCode, EXIT_CODES.PROBE_FAIL);
      assert.equal(refusedPop.report.checks[0].direct.ok && !refusedPop.report.checks[0].relay.ok, true);
    } finally { await gw3.close(); }
  } finally { await peer.close(); await gw.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('OFF-1D-09: runner offline pass, userinfo URL rejection, and base64/upstream-502 redaction across file, return & CLI stdout/stderr', async () => {
  const tmpDir = makeTempDir('compat1d-r8-report-');
  const reportPath = path.join(tmpDir, 'report.json');
  const leakedDetail = 'UPSTREAM_RAW_DETAIL_LEAK_XYZ_987';
  const synthB64 = Buffer.from('SYNTHETIC_SECRET_BASE64_TOKEN_123456').toString('base64');
  const gwLeakCli = await startMock3VerGateway('v1.1.2', { failModelOptionsDetail: `${leakedDetail} ${synthB64}` });
  const gwLeakInProc = await startMock3VerGateway('v1.1.2', { failModelOptionsDetail: `${leakedDetail} ${synthB64}` });
  try {
    const okRun = await runCompatMatrix(['--mode=offline', `--report-out=${reportPath}`], {});
    assert.equal(okRun.exitCode, EXIT_CODES.OK);
    assert.equal(okRun.report.ok, true);

    const credRun = await runRunnerCliAsync(['--mode=live', '--versions=v1.1.2'], { ...process.env, COMPAT_MATRIX_URL_V112: 'http://alice:SuperSecretPass99@127.0.0.1:18712', COMPAT_MATRIX_PASS_V112: 'pw12345' });
    assert.equal(credRun.status, EXIT_CODES.CONFIG_ERROR);
    assert.equal(`${credRun.stdout}${credRun.stderr}`.includes('SuperSecretPass99'), false);

    const leakReportPath = path.join(tmpDir, 'leak-report.json');
    const cliLeak = await runRunnerCliAsync(['--mode=live', '--versions=v1.1.2', `--report-out=${leakReportPath}`], {
      ...process.env, COMPAT_MATRIX_URL_V112: gwLeakCli.url, COMPAT_MATRIX_PASS_V112: gwLeakCli.password, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gwLeakCli.fixtures }),
    });
    assert.equal(cliLeak.status, EXIT_CODES.PROBE_FAIL);
    const fileText = fs.readFileSync(leakReportPath, 'utf8');
    assert.equal(JSON.parse(fileText).checks[0].direct.errorInfo.status, 502);

    // Separate fresh gateway so in-process run actually hits the same HTTP 502 (not preflight failure)
    const inProcLeak = await runCompatMatrix(['--mode=live', '--versions=v1.1.2'], {
      COMPAT_MATRIX_URL_V112: gwLeakInProc.url, COMPAT_MATRIX_PASS_V112: gwLeakInProc.password, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gwLeakInProc.fixtures }),
    });
    assert.equal(inProcLeak.exitCode, EXIT_CODES.PROBE_FAIL);
    assert.equal(inProcLeak.report.checks[0].direct.errorInfo.status, 502);
    assert.match(inProcLeak.report.checks[0].direct.errorInfo.code, /^(?:ERR_)?HTTP_502$/);
    const retText = JSON.stringify(inProcLeak);
    for (const surface of [fileText, retText, cliLeak.stdout, cliLeak.stderr]) {
      assert.equal(surface.includes(leakedDetail), false);
      assert.equal(surface.includes(synthB64), false);
      assert.equal(surface.includes(gwLeakCli.password), false);
    }

    assert.throws(() => parseMatrixConfig(['--unknown-flag=1'], {}, DEFAULT_FLUX_ROOT), /Unknown flag/);
    const synthHost = ['203', '0', '113', '42'].join('.');
    const hexKey = 'a'.repeat(64);
    const redacted = sanitizeMatrixReport({ popTicket: 'pt_s', nested: [{ url: `wss://u:p@${synthHost}:14443/ws?ticket=abc`, text: `{"password":"inline_pw"} ${synthB64} ${hexKey} 127.0.0.1:18712` }] }, ['KnownSecretVal123']);
    assert.equal(redacted.popTicket, '<REDACTED>');
    assert.equal(redacted.nested[0].url.includes(synthHost) || redacted.nested[0].url.includes('14443') || redacted.nested[0].url.includes('u:p'), false);
    assert.equal(redacted.nested[0].text.includes('inline_pw') || redacted.nested[0].text.includes(synthB64), false);
    assert.equal(redacted.nested[0].text.includes('127.0.0.1:18712'), true);
    assert.equal(sanitizeErrorText(Buffer.from('KnownSecretVal123').toString('base64'), ['KnownSecretVal123']).includes('S25vd2'), false);
  } finally { await gwLeakCli.close(); await gwLeakInProc.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('OFF-1D-10: compatibility matrix runbook doc covers 3 versions, in_process, --fixtures-file, .bin stream 415 & zero secrets', () => {
  const docPath = path.join(REPO_ROOT, 'docs/testing/hermes-3-version-compat-matrix.md');
  const text = fs.readFileSync(docPath, 'utf8');
  for (const marker of ['v0.22.5', 'v1.0.7', 'v1.1.2', 'plugins.isolation: in_process', 'compat-matrix-runner.mjs', '--relay-session-file', '--fixtures-file', '/api/fs/stat', '415']) {
    assert.ok(text.includes(marker), `Runbook doc must reference "${marker}"`);
  }
  const ipMatches = text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || [];
  for (const ip of ipMatches) assert.ok(ip === '127.0.0.1' || ip === '0.0.0.0', `Non-loopback IP in runbook: ${ip}`);
  assert.equal(/\bhf_pre_[A-Za-z0-9_-]+/.test(text), false);
  assert.equal(/\bBearer\s+(?!<REDACTED>|tokens?\b)[A-Za-z0-9._~+/=-]+/i.test(text), false);
});
