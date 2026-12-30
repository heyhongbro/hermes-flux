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
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    child.once('error', reject);
    child.once('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}

function makeTempDir(prefix) {
  const base = process.env.COMPAT_MATRIX_TMP_DIR
    || (process.platform === 'win32' && fs.existsSync('D:\\') ? path.join('D:\\', 'tmp') : os.tmpdir());
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

async function getClosedLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const port = srv.address().port; srv.close(() => resolve(port)); });
  });
}

let cachedModules = null;
async function getModules() {
  if (!cachedModules) cachedModules = await loadClientModules(REPO_ROOT, { require1b: false });
  return cachedModules;
}

function createCapabilityStoreDouble() {
  const state = new Map();
  let nextInv = 1;
  const ensure = (id) => {
    if (!state.has(id)) {
      state.set(id, { gatewayId: id, clientInstanceId: 'init', socketGeneration: 0, invalidationVersion: nextInv++, transportKind: 'direct-remote', rawVersion: null, installId: null, transport: { relayAllowsNativeAuth: true, relayAllowsPluginWs: true, replayPaging: false }, negativeCache: {}, byProfile: { default: { fsRename: 'unknown', statusVerified: false } } });
    }
    return state.get(id);
  };
  const invalidateGateway = (id, _reason, ctx = {}) => {
    const prev = ensure(id);
    const transportKind = ctx.transportKind ?? prev.transportKind;
    const fresh = { gatewayId: id, clientInstanceId: ctx.clientInstanceId ?? prev.clientInstanceId, socketGeneration: ctx.socketGeneration ?? prev.socketGeneration, invalidationVersion: nextInv++, transportKind, rawVersion: ctx.rawVersion !== undefined ? ctx.rawVersion : null, installId: ctx.installId !== undefined ? ctx.installId : null, transport: { relayAllowsNativeAuth: transportKind !== 'relay', relayAllowsPluginWs: transportKind !== 'relay', replayPaging: false }, negativeCache: {}, byProfile: { default: { fsRename: 'unknown', statusVerified: false } } };
    state.set(id, fresh);
    return fresh;
  };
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
      if (!update.ok && update.error?.source === 'gateway') ensure(fence.gatewayId).negativeCache[update.capability] = 'unsupported';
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

test('OFF-1D-02: real captured snapshots in Part A/B capability-store, pool switch hook, single-version guard & --require-1b', async () => {
  const modules = await getModules();
  const gw112 = await startMock3VerGateway('v1.1.2');
  const gw0225 = await startMock3VerGateway('v0.22.5');
  try {
    const r112 = await runVersionProbes({ version: 'v1.1.2', baseUrl: gw112.url, username: gw112.username, password: gw112.password, modules, fixtures: gw112.fixtures });
    const r0225 = await runVersionProbes({ version: 'v0.22.5', baseUrl: gw0225.url, username: gw0225.username, password: gw0225.password, modules, fixtures: gw0225.fixtures });
    assert.equal(r112.statusSnapshot.rawVersion, '1.1.2');
    assert.equal(r112.statusSnapshot.statusVerified, true);
    assert.equal(r112.statusSnapshot.statusMetadata.fsRename, true);
    assert.equal(r0225.statusSnapshot.rawVersion, '0.22.5');

    const pool = new modules.core.GatewayConnectionPool({
      createClient: (wsUrl) => ({ url: wsUrl, connect() {}, disconnect() {}, onEvent: () => () => {}, onStatusChange: () => () => {}, getSocketGeneration: () => 1, setTicket() {}, setWsOrigin() {} }),
    });
    pool.addGateway({ id: 'gw-switch', name: 'Switch', url: gw112.url, routeKind: 'direct', enabled: true });
    pool.getSlot('gw-switch').ticket = 'stale-ticket';
    pool.getSlot('gw-switch').activeRouteKind = 'direct';

    const store = modules.has1b ? modules.core.createGatewayCapabilityStore() : createCapabilityStoreDouble();
    const capRes = runCapabilityStoreChecks({
      capabilityStore: store,
      gatewayId: 'gw-switch',
      v112Snapshot: r112.statusSnapshot,
      v0225Snapshot: r0225.statusSnapshot,
      triggerTransportSwitch: ({ gatewayId, nextTransportKind, nextSocketGeneration, v112Snapshot }) => {
        pool.updateGatewayConfig(gatewayId, { url: 'https://inst_switch.relay.hermes.internal', routeKind: 'relay' });
        assert.equal(pool.getSlot(gatewayId).ticket, undefined);
        assert.equal(pool.getSlot(gatewayId).activeRouteKind, undefined);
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

  const fixtureRoot = makeTempDir('compat1d-r3-missing-1b-');
  try {
    const coreDist = path.join(fixtureRoot, 'packages/core/dist');
    fs.mkdirSync(coreDist, { recursive: true });
    fs.writeFileSync(path.join(coreDist, 'index.js'), 'export function aggregateMultiGatewaySnapshots(){}\nexport function reduceGatewayEvent(){}\nexport function parseGatewayReadyParams(){}\nexport class HermesGatewayClient{}\nexport class GatewayConnectionPool{}\nexport class RelayTunnelClient{}\nexport function resumeSessionAfterMigration(){}\n', 'utf8');
    const res = await runCompatMatrix(['--mode=offline', '--require-1b', `--flux-root=${fixtureRoot}`], {});
    assert.equal(res.exitCode, EXIT_CODES.CONFIG_ERROR);
    assert.equal(res.report.errorCode, 'MISSING_1B_EXPORTS');
  } finally { fs.rmSync(fixtureRoot, { recursive: true, force: true }); }
});

test('OFF-1D-03: v0.22.5 legacy REST, -32601 client.hello, both ready envelopes, and strict unrelated-record preservation', async () => {
  const modules = await getModules();
  for (const readyEnvelope of ['event', 'direct']) {
    const gw = await startMock3VerGateway('v0.22.5', { readyEnvelope });
    try {
      const result = await runVersionProbes({ version: 'v0.22.5', baseUrl: gw.url, username: gw.username, password: gw.password, modules, fixtures: gw.fixtures });
      assert.equal(result.ok, true);
      assert.equal(result.wsReadyKeys, 4);
      const st = gw.getState();
      assert.equal(st.cronJobCount, 0);
      assert.deepEqual(st.learningNodeIds, ['memory:memory:0:unrelated-first']);
    } finally { await gw.close(); }
  }
});

test('OFF-1D-04: v1.0.7 wrong-Origin 403, continuity 400 + save strip, rename restore, missing/mismatched manifest -> 0 writes', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v1.0.7');
  try {
    assert.equal((await fetch(`${gw.url}/auth/password-login`, { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ username: gw.username, password: gw.password }) })).status, 403);
    const result = await runVersionProbes({ version: 'v1.0.7', baseUrl: gw.url, username: gw.username, password: gw.password, modules, fixtures: gw.fixtures });
    assert.equal(result.ok, true);
    assert.equal(result.wsReadyKeys, 10);
    const st = gw.getState();
    assert.equal(st.cronJobCount, 0);
    assert.equal(st.uploadCount, 0);
    assert.deepEqual(st.learningNodeIds, ['memory:memory:0:unrelated-first']);
    assert.ok(st.fsPaths.includes('workspace/unrelated-first.txt'));
    assert.ok(st.fsPaths.includes('workspace/src-desktop.txt'), 'Renamed file must be restored to original path in finally');
    assert.equal(st.fsPaths.includes('workspace/dst-desktop.txt'), false);
    assert.ok(st.cronPutLog.some((p) => Object.prototype.hasOwnProperty.call(p.updates, 'continuity')));
    assert.ok(st.cronPutLog.some((p) => p.updates.prompt === 'compat probe updated' && !Object.prototype.hasOwnProperty.call(p.updates, 'continuity')));
  } finally { await gw.close(); }

  const gwGuard = await startMock3VerGateway('v1.0.7');
  try {
    const before = gwGuard.getState();
    await assert.rejects(() => runVersionProbes({ version: 'v1.0.7', baseUrl: gwGuard.url, username: gwGuard.username, password: gwGuard.password, modules, fixtures: { ...gwGuard.fixtures, learning: { desktopNodeId: 'nonexistent-1', mobileNodeId: 'nonexistent-2' } } }), /Fixture manifest mismatch/);
    assert.deepEqual(gwGuard.getState(), before, 'Mismatched manifest must perform 0 writes');

    const noManifestLive = await runCompatMatrix(['--mode=live', '--versions=v1.0.7'], { COMPAT_MATRIX_URL_V107: gwGuard.url, COMPAT_MATRIX_PASS_V107: gwGuard.password });
    assert.equal(noManifestLive.exitCode, EXIT_CODES.CONFIG_ERROR);
    assert.equal(noManifestLive.report.errorCode, 'MISSING_FIXTURES_MANIFEST');
    assert.deepEqual(gwGuard.getState(), before, 'Missing live manifest must perform 0 writes');
  } finally { await gwGuard.close(); }
});

test('OFF-1D-05: v1.1.2 manifest isolation, real WS reconnect seq resume, mid-probe cleanup, and surfaced delete failures', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v1.1.2');
  try {
    const result = await runVersionProbes({ version: 'v1.1.2', baseUrl: gw.url, username: gw.username, password: gw.password, modules, fixtures: gw.fixtures });
    assert.equal(result.ok, true);
    assert.equal(result.wsReadyKeys, 12);
    assert.deepEqual(result.resumedSeqs, [1, 2, 3]);
    const st = gw.getState();
    assert.equal(st.wsConnectionCount, 2);
    assert.deepEqual(st.learningNodeIds, ['memory:memory:0:unrelated-first']);
    assert.deepEqual(st.pendingMemoryIds, ['mem-unrelated-0']);
    assert.ok(st.fsPaths.includes('workspace/src-desktop.txt') && st.fsPaths.includes('workspace/unrelated-first.txt'));
    assert.equal(st.cronJobCount, 0);
    assert.equal(st.uploadCount, 0);
  } finally { await gw.close(); }

  const gwNoGap = await startMock3VerGateway('v1.1.2');
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwNoGap.url, username: gwNoGap.username, password: gwNoGap.password, modules, fixtures: { ...gwNoGap.fixtures, resume: { sessionId: 'sess-resume-1' } } }), /gapEventsUrl/);
  } finally { await gwNoGap.close(); }

  const gwFail = await startMock3VerGateway('v1.1.2');
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwFail.url, username: gwFail.username, password: gwFail.password, modules, fixtures: gwFail.fixtures, injectFailureAfterWrite: true }), /Injected mid-probe failure/);
    assert.equal(gwFail.getState().cronJobCount, 0);
    assert.equal(gwFail.getState().uploadCount, 0);
    assert.ok(gwFail.getState().fsPaths.includes('workspace/src-desktop.txt'));
  } finally { await gwFail.close(); }

  const gwDelFail = await startMock3VerGateway('v1.1.2', { failFileDelete: true });
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwDelFail.url, username: gwDelFail.username, password: gwDelFail.password, modules, fixtures: gwDelFail.fixtures }), /Cleanup failed:.*upload-delete/);
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwDelFail.url, username: gwDelFail.username, password: gwDelFail.password, modules, fixtures: { ...gwDelFail.fixtures, learning: { desktopNodeId: 'memory:memory:0:unrelated-first', mobileNodeId: 'missing' } } }), /Fixture manifest mismatch/);
  } finally { await gwDelFail.close(); }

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
    const up = await fetch(`${gw.url}/api/chat/file-upload`, { method: 'POST', headers: { origin: gw.url, cookie, 'content-type': part.contentType }, body: part.body });
    assert.equal(up.status, 200);
    const { path: storedPath } = await up.json();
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
    assert.equal((await fetch(streamUrl)).status, 404);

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

test('OFF-1D-08: passing binary-peer dual-path (exit 0), WsOpenAck 403, and fail-closed Relay (exit 2 & exit 1)', async () => {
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
  const tmpDir = makeTempDir('compat1d-r3-relay-');
  const fakeSidecar = path.join(tmpDir, 'sidecar.bin');
  fs.writeFileSync(fakeSidecar, 'stub', 'utf8');
  try {
    // 1. Passing end-to-end dual-path (direct-and-relay) over real loopback binary-peer POP -> exit 0!
    const sessionJson = JSON.stringify({
      'v1.1.2': {
        instanceId: 'inst_dual_pass',
        clientPrivKeyHex: Buffer.from(clientKp.privateKeyRaw).toString('hex'),
        clientPubKeyHex: Buffer.from(clientKp.publicKeyRaw).toString('hex'),
        gwPubKeyHex: Buffer.from(gwKp.publicKeyRaw).toString('hex'),
        ticketMintUrl: peer.ticketMintUrl,
      },
    });
    const dualRes = await runCompatMatrix(
      ['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=${peer.popWsUrl}`],
      { COMPAT_MATRIX_URL_V112: gw.url, COMPAT_MATRIX_PASS_V112: gw.password, COMPAT_MATRIX_RELAY_SESSION_JSON: sessionJson, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gw.fixtures }) },
    );
    assert.equal(dualRes.exitCode, EXIT_CODES.OK, `Dual-path must exit 0, got: ${JSON.stringify(dualRes.report)}`);
    assert.equal(dualRes.report.checks[0].direct.ok, true);
    assert.equal(dualRes.report.checks[0].relay.ok, true);
    assert.equal(dualRes.report.checks[0].relay.popMintCount, 2);
    assert.equal(dualRes.report.checks[0].relay.wsMintCount, 2);
    assert.deepEqual(dualRes.report.checks[0].relay.resumedSeqs, [3, 4, 5]);

    const peerStats = peer.getStats();
    assert.equal(peerStats.tunnelConnections, 2);
    assert.equal(peerStats.redeemedTicketCount, 2);
    assert.ok(peerStats.recordedHttpRequests.every((r) => r.path.startsWith('/') && !r.path.startsWith('http')), 'RelayTunnelClient must pass leading-slash path (3-arg fetch)');
    const loginReq = peerStats.recordedHttpRequests.find((r) => r.path === '/auth/password-login');
    assert.equal(loginReq?.method, 'POST');
    assert.equal(JSON.parse(loginReq.bodyText).username, gw.username);
    assert.ok(peerStats.recordedWsOpens.some((w) => w.path === '/api/ws'));

    // 2. Real RelayTunnelClient WsOpenAck 403 frame decode + non-open check against same binary peer
    const mintRes = await (await fetch(peer.ticketMintUrl, { method: 'POST' })).json();
    const rejClient = new core.RelayTunnelClient({
      instanceId: 'inst_dual_pass', popWsUrl: peer.popWsUrl, popTicket: new Uint8Array(Buffer.from(mintRes.popTicketHex, 'hex')),
      clientPrivKey: clientKp.privateKeyRaw, clientPubKey: clientKp.publicKeyRaw, gwPubKey: gwKp.publicKeyRaw,
    });
    try {
      const sock = rejClient.openRpcSocket('/api/plugins/kanban/events', '');
      let opened = false; let errored = false;
      await new Promise((resolve) => { sock.onopen = () => { opened = true; }; sock.onerror = () => { errored = true; }; sock.onclose = () => resolve(); });
      assert.equal(opened, false);
      assert.equal(errored, true);
      assert.ok(peer.getStats().observedRejectedAcks.includes(403));
    } finally { rejClient.dispose(); }

    // 3. Fail-closed checks: missing Relay session exits 2; refusing POP exits 1 (never falling back to direct)
    const closedPort = await getClosedLoopbackPort();
    const gw2 = await startMock3VerGateway('v1.1.2');
    try {
      const baseEnv = { COMPAT_MATRIX_URL_V112: gw2.url, COMPAT_MATRIX_PASS_V112: gw2.password, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gw2.fixtures }) };
      const missingSess = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=ws://127.0.0.1:${closedPort}`], baseEnv);
      assert.equal(missingSess.exitCode, EXIT_CODES.CONFIG_ERROR);

      const refusedPop = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=ws://127.0.0.1:${closedPort}`], { ...baseEnv, COMPAT_MATRIX_RELAY_SESSION_JSON: sessionJson });
      assert.equal(refusedPop.exitCode, EXIT_CODES.PROBE_FAIL);
      assert.equal(refusedPop.report.checks[0].direct.ok, true);
      assert.equal(refusedPop.report.checks[0].relay.ok, false);
    } finally { await gw2.close(); }
  } finally { await peer.close(); await gw.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('OFF-1D-09: runner offline pass, userinfo URL rejection, base64/upstream-detail redaction across file, return & CLI stdout/stderr', async () => {
  const tmpDir = makeTempDir('compat1d-r3-report-');
  const reportPath = path.join(tmpDir, 'report.json');
  const leakedDetail = 'UPSTREAM_RAW_DETAIL_LEAK_XYZ_987';
  const synthB64 = Buffer.from('SYNTHETIC_SECRET_BASE64_TOKEN_123456').toString('base64');
  const gwLeak = await startMock3VerGateway('v1.1.2', { failModelOptionsDetail: `${leakedDetail} ${synthB64}` });
  try {
    const okRun = await runCompatMatrix(['--mode=offline', `--report-out=${reportPath}`], {});
    assert.equal(okRun.exitCode, EXIT_CODES.OK);
    assert.equal(okRun.report.ok, true);

    // Reject credentialed URLs (userinfo) without echoing them in return value or CLI stderr
    const credRun = await runRunnerCliAsync(['--mode=live', '--versions=v1.1.2'], {
      ...process.env, COMPAT_MATRIX_URL_V112: 'http://alice:SuperSecretPass99@127.0.0.1:18712', COMPAT_MATRIX_PASS_V112: 'pw12345',
    });
    assert.equal(credRun.status, EXIT_CODES.CONFIG_ERROR);
    assert.equal(`${credRun.stdout}${credRun.stderr}`.includes('SuperSecretPass99'), false);
    assert.equal(`${credRun.stdout}${credRun.stderr}`.includes('alice'), false);

    // Upstream HTTP 502 with raw detail + synthetic base64 -> stripped from report file, return value, AND CLI stdout/stderr
    const leakReportPath = path.join(tmpDir, 'leak-report.json');
    const cliLeak = await runRunnerCliAsync(['--mode=live', '--versions=v1.1.2', `--report-out=${leakReportPath}`], {
      ...process.env, COMPAT_MATRIX_URL_V112: gwLeak.url, COMPAT_MATRIX_PASS_V112: gwLeak.password, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gwLeak.fixtures }),
    });
    assert.equal(cliLeak.status, EXIT_CODES.PROBE_FAIL);
    const fileText = fs.readFileSync(leakReportPath, 'utf8');
    const parsedReport = JSON.parse(fileText);
    assert.equal(parsedReport.checks[0].direct.errorInfo.status, 502);
    assert.match(parsedReport.checks[0].direct.errorInfo.code, /^(?:ERR_)?HTTP_502$/);
    const inProcLeak = await runCompatMatrix(['--mode=live', '--versions=v1.1.2'], {
      COMPAT_MATRIX_URL_V112: gwLeak.url, COMPAT_MATRIX_PASS_V112: gwLeak.password, COMPAT_MATRIX_FIXTURES_JSON: JSON.stringify({ 'v1.1.2': gwLeak.fixtures }),
    });
    assert.equal(inProcLeak.exitCode, EXIT_CODES.PROBE_FAIL);
    const retText = JSON.stringify(inProcLeak);
    for (const surface of [fileText, retText, cliLeak.stdout, cliLeak.stderr]) {
      assert.equal(surface.includes(leakedDetail), false, 'Upstream raw detail must never leak');
      assert.equal(surface.includes(synthB64), false, 'Synthetic base64 token must never leak');
      assert.equal(surface.includes(gwLeak.password), false, 'Gateway password must never leak');
    }

    assert.throws(() => parseMatrixConfig(['--unknown-flag=1'], {}, DEFAULT_FLUX_ROOT), /Unknown flag/);
    const synthHost = ['203', '0', '113', '42'].join('.');
    const hexKey = 'a'.repeat(64);
    const redacted = sanitizeMatrixReport(
      { popTicket: 'pt_s', wsTicket: 'wt_s', clientPrivKey: hexKey, nested: [{ url: `wss://u:p@${synthHost}:14443/ws?ticket=abc`, text: `{"password":"inline_pw"} ${synthB64} ${hexKey} 127.0.0.1:18712` }] },
      ['KnownSecretVal123'],
    );
    assert.equal(redacted.popTicket, '<REDACTED>');
    assert.equal(redacted.nested[0].url.includes(synthHost), false);
    assert.equal(redacted.nested[0].url.includes('14443'), false);
    assert.equal(redacted.nested[0].url.includes('u:p'), false);
    assert.equal(redacted.nested[0].text.includes('inline_pw'), false);
    assert.equal(redacted.nested[0].text.includes(synthB64), false);
    assert.equal(redacted.nested[0].text.includes('127.0.0.1:18712'), true);
    assert.equal(sanitizeErrorText(Buffer.from('KnownSecretVal123').toString('base64'), ['KnownSecretVal123']).includes('S25vd2'), false);
  } finally { await gwLeak.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('OFF-1D-10: compatibility matrix runbook doc covers 3 versions, in_process, --fixtures-file, .bin stream 415 & zero secrets', () => {
  const docPath = path.join(REPO_ROOT, 'docs/testing/hermes-3-version-compat-matrix.md');
  assert.equal(fs.existsSync(docPath), true);
  const text = fs.readFileSync(docPath, 'utf8');
  for (const marker of ['v0.22.5', 'v1.0.7', 'v1.1.2', 'plugins.isolation: in_process', 'compat-matrix-runner.mjs', '--relay-session-file', '--fixtures-file', '415']) {
    assert.ok(text.includes(marker), `Runbook doc must reference "${marker}"`);
  }
  const ipMatches = text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || [];
  for (const ip of ipMatches) assert.ok(ip === '127.0.0.1' || ip === '0.0.0.0', `Non-loopback IP in runbook: ${ip}`);
  assert.equal(/\bhf_pre_[A-Za-z0-9_-]+/.test(text), false);
  assert.equal(/\bBearer\s+(?!<REDACTED>|tokens?\b)[A-Za-z0-9._~+/=-]+/i.test(text), false);
});
