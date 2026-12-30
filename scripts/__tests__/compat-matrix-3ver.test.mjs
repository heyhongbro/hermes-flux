/**
 * Offline 3-version Hermes Agent compatibility matrix contract & integration suite (OFF-1D-01..OFF-1D-10).
 * Runs deterministically on Linux & Windows CI with zero VPS SSH, zero external network, and zero skips.
 * (scripts/__tests__/compat-matrix-3ver.test.mjs)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_FLUX_ROOT, EXIT_CODES, parseMatrixConfig, sanitizeErrorText, sanitizeMatrixReport } from '../e2e/compat-matrix/config.mjs';
import { startMock3VerGateway, startMockProxyAndHitCounter } from '../e2e/compat-matrix/mock-3ver-gateways.mjs';
import { buildMultipartWavPayload, createDeterministicWav, loadClientModules, runProxyBoundaryProbes, runVersionProbes } from '../e2e/compat-matrix/probes.mjs';
import { runCapabilityStoreChecks } from '../e2e/compat-matrix/relay-session.mjs';
import { runCompatMatrix } from '../e2e/compat-matrix-runner.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function makeTempDir(prefix) {
  const base = process.platform === 'win32' && fs.existsSync('D:\\') ? path.join('D:\\', 'tmp') : os.tmpdir();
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
      state.set(id, { gatewayId: id, clientInstanceId: 'init', socketGeneration: 0, invalidationVersion: nextInv++, transportKind: 'direct-remote', rawVersion: null, installId: null, transport: { relayAllowsNativeAuth: true, relayAllowsPluginWs: true }, negativeCache: {}, byProfile: { default: { fsRename: 'unknown', statusVerified: false } } });
    }
    return state.get(id);
  };
  const invalidateGateway = (id, _reason, ctx = {}) => {
    const prev = ensure(id);
    const transportKind = ctx.transportKind ?? prev.transportKind;
    const fresh = { gatewayId: id, clientInstanceId: ctx.clientInstanceId ?? prev.clientInstanceId, socketGeneration: ctx.socketGeneration ?? prev.socketGeneration, invalidationVersion: nextInv++, transportKind, rawVersion: ctx.rawVersion !== undefined ? ctx.rawVersion : null, installId: ctx.installId !== undefined ? ctx.installId : null, transport: { relayAllowsNativeAuth: transportKind !== 'relay', relayAllowsPluginWs: transportKind !== 'relay' }, negativeCache: {}, byProfile: { default: { fsRename: 'unknown', statusVerified: false } } };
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
      if (c.rawVersion && nextVer && c.rawVersion !== nextVer) {
        c = invalidateGateway(id, 'version-change', { clientInstanceId: snap.clientInstanceId ?? c.clientInstanceId, socketGeneration: snap.socketGeneration ?? c.socketGeneration, transportKind: snap.transportKind ?? c.transportKind, rawVersion: nextVer, installId: snap.installId ?? c.installId });
      }
      c.rawVersion = nextVer;
      c.byProfile.default = { fsRename: snap.verified === true ? (snap.fsRename === true ? 'supported' : nextVer === '0.22.5' ? 'legacy' : 'unknown') : 'unknown', statusVerified: Boolean(snap.verified) };
      return c;
    },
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

test('OFF-1D-02: route switch, Part A/B capability-store downgrade invalidation, and merge-safe --require-1b fixture', async () => {
  const modules = await getModules();
  const pool = new modules.core.GatewayConnectionPool({
    createClient: (wsUrl) => ({ url: wsUrl, connect() {}, disconnect() {}, onEvent: () => () => {}, onStatusChange: () => () => {}, getSocketGeneration: () => 1, setTicket() {}, setWsOrigin() {} }),
  });
  pool.addGateway({ id: 'gw-switch', name: 'Switch', url: 'http://127.0.0.1:18712', routeKind: 'direct', enabled: true });
  pool.getSlot('gw-switch').ticket = 'stale-ticket';
  pool.getSlot('gw-switch').activeRouteKind = 'direct';
  pool.updateGatewayConfig('gw-switch', { url: 'https://inst_switch.relay.hermes.internal', routeKind: 'relay' });
  assert.equal(pool.getSlot('gw-switch').ticket, undefined);
  assert.equal(pool.getSlot('gw-switch').activeRouteKind, undefined);
  pool.removeGateway('gw-switch');

  const store = modules.has1b ? modules.core.createGatewayCapabilityStore() : createCapabilityStoreDouble();
  const capRes = runCapabilityStoreChecks({ capabilityStore: store, gatewayId: 'gw-compat-1d', v112Status: { rawVersion: '1.1.2', installId: 'inst-112' }, v0225Status: { rawVersion: '0.22.5', installId: 'inst-0225' } });
  assert.equal(capRes.partATransportSwitchOk, true);
  assert.equal(capRes.partBVersionOnlyDowngradeOk, true);
  assert.equal(capRes.partBFsRename, 'legacy');

  const fixtureRoot = makeTempDir('compat1d-r2-missing-1b-');
  try {
    const coreDist = path.join(fixtureRoot, 'packages/core/dist');
    fs.mkdirSync(coreDist, { recursive: true });
    fs.writeFileSync(path.join(coreDist, 'index.js'), 'export function aggregateMultiGatewaySnapshots(){}\nexport function reduceGatewayEvent(){}\nexport function parseGatewayReadyParams(){}\nexport class HermesGatewayClient{}\nexport class GatewayConnectionPool{}\nexport class RelayTunnelClient{}\nexport function resumeSessionAfterMigration(){}\n', 'utf8');
    const res = await runCompatMatrix(['--mode=offline', '--require-1b', `--flux-root=${fixtureRoot}`], {});
    assert.equal(res.exitCode, EXIT_CODES.CONFIG_ERROR);
    assert.equal(res.report.errorCode, 'MISSING_1B_EXPORTS');
  } finally { fs.rmSync(fixtureRoot, { recursive: true, force: true }); }
});

test('OFF-1D-03: v0.22.5 legacy REST fixes, -32601 client.hello, and both event & direct gateway.ready envelopes', async () => {
  const modules = await getModules();
  for (const readyEnvelope of ['event', 'direct']) {
    const gw = await startMock3VerGateway('v0.22.5', { readyEnvelope });
    try {
      const result = await runVersionProbes({ version: 'v0.22.5', baseUrl: gw.url, username: gw.username, password: gw.password, modules });
      assert.equal(result.ok, true);
      assert.equal(result.wsReadyKeys, 4);
      assert.equal(gw.getState().cronJobCount, 0);
    } finally { await gw.close(); }
  }
});

test('OFF-1D-04: v1.0.7 auth wrong-Origin 403, continuity 400 + save(draft,original) strip, {path,name} rename, hello 4001', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v1.0.7');
  try {
    assert.equal((await fetch(`${gw.url}/auth/password-login`, { method: 'POST', headers: { origin: 'http://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ username: gw.username, password: gw.password }) })).status, 403);
    const result = await runVersionProbes({ version: 'v1.0.7', baseUrl: gw.url, username: gw.username, password: gw.password, modules });
    assert.equal(result.ok, true);
    assert.equal(result.wsReadyKeys, 10);
    assert.equal(result.streaming?.binStream415, true);
    const st = gw.getState();
    assert.equal(st.cronJobCount, 0);
    assert.equal(st.uploadCount, 0);
    assert.ok(st.cronPutLog.some((p) => Object.prototype.hasOwnProperty.call(p.updates, 'continuity')));
    assert.ok(st.cronPutLog.some((p) => p.updates.prompt === 'compat probe updated' && !Object.prototype.hasOwnProperty.call(p.updates, 'continuity')));
  } finally { await gw.close(); }
});

test('OFF-1D-05: v1.1.2 memory/pending drain, real WS reconnect seq resume, and mid-probe error finally cleanup', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v1.1.2');
  try {
    const result = await runVersionProbes({
      version: 'v1.1.2', baseUrl: gw.url, username: gw.username, password: gw.password, modules,
      onEmitGapEvents: (sid) => {
        gw.emitSessionEvent(sid, { seq: 2, eventId: 'ev-2', kind: 'message.delta', payload: { text: 'gap-2' } });
        gw.emitSessionEvent(sid, { seq: 3, eventId: 'ev-3', kind: 'message.delta', payload: { text: 'gap-3' } });
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.wsReadyKeys, 12);
    assert.deepEqual(result.resumedSeqs, [1, 2, 3]);
    const st = gw.getState();
    assert.equal(st.wsConnectionCount, 2);
    assert.equal(st.pendingMemoryCount, 0);
    assert.equal(st.cronJobCount, 0);
    assert.equal(st.uploadCount, 0);
  } finally { await gw.close(); }

  const gwFail = await startMock3VerGateway('v1.1.2');
  try {
    await assert.rejects(() => runVersionProbes({ version: 'v1.1.2', baseUrl: gwFail.url, username: gwFail.username, password: gwFail.password, modules, injectFailureAfterWrite: true }), /Injected mid-probe failure/);
    assert.equal(gwFail.getState().cronJobCount, 0);
    assert.equal(gwFail.getState().uploadCount, 0);
  } finally { await gwFail.close(); }
});

test('OFF-1D-06: v1.1.2 .wav Range 206/416, matched-query ticket enforcement, and .bin upload 200 -> stream 415', async () => {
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

    const binPart = buildMultipartWavPayload(new Uint8Array([9, 8, 7, 6]), 'file', 'raw.bin');
    const binUp = await fetch(`${gw.url}/api/chat/file-upload`, { method: 'POST', headers: { origin: gw.url, cookie, 'content-type': binPart.contentType }, body: binPart.body });
    assert.equal(binUp.status, 200);
    const { path: binPath } = await binUp.json();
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

test('OFF-1D-08: forbidden fault, RelayTunnelClient WsOpenAck 403, and P0-1 direct-and-relay fail-closed (exit 2 & exit 1)', async () => {
  const leakyForbidden = await startMockProxyAndHitCounter({ allowForbiddenPath: true });
  try {
    await assert.rejects(() => runProxyBoundaryProbes({ proxyUrl: leakyForbidden.proxyUrl, getStats: leakyForbidden.getStats }), /Forbidden path.*must return 403/);
    assert.ok(leakyForbidden.getStats().upstreamForbiddenHits > 0);
  } finally { await leakyForbidden.close(); }

  const { core } = await getModules();
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const sha = async (d) => new Uint8Array(await subtle.digest('SHA-256', toAb(d)));
  const hk2 = async (ck, ikm) => {
    const prk = new Uint8Array(await subtle.sign('HMAC', await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), toAb(ikm)));
    const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
    const t2In = new Uint8Array(t1.length + 1); t2In.set(t1); t2In[t1.length] = 2;
    return [t1, new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)))];
  };
  const aes = async (op, k, n, ad, data) => new Uint8Array(await subtle[op]({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, [op]), toAb(data)));

  const clientKp = await core.generateX25519KeyPairRaw();
  const gwKp = await core.generateX25519KeyPairRaw();
  let observedAckStatus = 0;

  const client = new core.RelayTunnelClient({
    instanceId: 'inst_off08', popWsUrl: 'ws://127.0.0.1:1', popTicket: Uint8Array.of(1, 2, 3),
    clientPrivKey: clientKp.privateKeyRaw, clientPubKey: clientKp.publicKeyRaw, gwPubKey: gwKp.publicKeyRaw,
    transportFactory: () => {
      let onMsg = () => {};
      let respSend = null; let respRecv = null;
      const respParser = new core.YamuxParser();
      let queue = Promise.resolve();
      return {
        sendBinary: (raw) => {
          queue = queue.then(async () => {
            const tf = core.decodeTunnelFrame(raw);
            if (tf.body?.kind === 'authHello') onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'authAck', value: { ok: true, popId: 'p1', errorCode: '' } } }));
            else if (tf.body?.kind === 'connectReq') onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'connectAck', value: { ok: true, errorCode: '' } } }));
            else if (tf.body?.kind === 'noiseData' && !respSend) {
              const msg1 = tf.body.value.ciphertext;
              const re = msg1.subarray(0, 32), encS = msg1.subarray(32, 80), encP1 = msg1.subarray(80, 96);
              const prologue = core.encodeCanonicalPrologue({ version: '1', instanceId: 'inst_off08', clientPubKey: clientKp.publicKeyRaw, gwPubKey: gwKp.publicKeyRaw, tunnelKind: 'client_admin' });
              const h0 = new Uint8Array(32); h0.set(core.NOISE_PROTOCOL_NAME);
              let ck = Uint8Array.from(h0), h = await sha(Uint8Array.from([...h0, ...prologue]));
              h = await sha(Uint8Array.from([...h, ...gwKp.publicKeyRaw])); h = await sha(Uint8Array.from([...h, ...re]));
              let k; [ck, k] = await hk2(ck, await core.x25519DhRaw(gwKp.privateKeyRaw, re));
              const sI = await aes('decrypt', k, core.encodeNoiseNonce(0n), h, encS);
              h = await sha(Uint8Array.from([...h, ...encS])); [ck, k] = await hk2(ck, await core.x25519DhRaw(gwKp.privateKeyRaw, sI));
              await aes('decrypt', k, core.encodeNoiseNonce(0n), h, encP1); h = await sha(Uint8Array.from([...h, ...encP1]));
              const eR = await core.generateX25519KeyPairRaw(); h = await sha(Uint8Array.from([...h, ...eR.publicKeyRaw]));
              [ck, k] = await hk2(ck, await core.x25519DhRaw(eR.privateKeyRaw, re)); [ck, k] = await hk2(ck, await core.x25519DhRaw(eR.privateKeyRaw, sI));
              const encP2 = await aes('encrypt', k, core.encodeNoiseNonce(0n), h, new Uint8Array(0));
              const [cI2R, cR2I] = await hk2(ck, new Uint8Array(0));
              respRecv = new core.NoiseCipherState(cI2R); respSend = new core.NoiseCipherState(cR2I);
              const msg2 = new Uint8Array(48); msg2.set(eR.publicKeyRaw, 0); msg2.set(encP2, 32);
              onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: msg2 } } }));
            } else if (tf.body?.kind === 'noiseData' && respRecv) {
              const pt = await respRecv.decrypt(tf.body.value.ciphertext);
              for (const yf of respParser.push(pt)) {
                if (yf.frameType !== core.YAMUX_TYPE_DATA) continue;
                for (const sf of new core.SubstreamFrameAccumulator().push(yf.data)) {
                  if (sf.payload?.kind === 'wsOpen' && sf.payload.value.path === '/api/plugins/kanban/events') {
                    const lp = core.encodeLengthPrefixedSubstream({ payload: { kind: 'wsOpenAck', value: { ok: false, status: 403, errorMessage: 'forbidden ws path' } } });
                    const decoded = core.decodeSubstreamFrame(lp.subarray(4));
                    observedAckStatus = decoded.payload?.kind === 'wsOpenAck' ? decoded.payload.value.status : 0;
                    const ct = await respSend.encrypt(core.encodeYamuxFrame({ frameType: core.YAMUX_TYPE_DATA, flags: core.YAMUX_FLAG_FIN, streamId: yf.streamId, length: 0, data: lp }));
                    onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct } } }));
                  }
                }
              }
            }
          });
        },
        close: () => {},
        onOpen: (h) => { queueMicrotask(() => h()); return () => {}; },
        onBinaryMessage: (h) => { onMsg = h; return () => {}; },
        onClose: () => () => {},
        onError: () => () => {},
      };
    },
  });
  try {
    const sock = client.openRpcSocket('/api/plugins/kanban/events', '');
    let opened = false; let errored = false;
    await new Promise((resolve) => { sock.onopen = () => { opened = true; }; sock.onerror = () => { errored = true; }; sock.onclose = () => resolve(); });
    assert.equal(observedAckStatus, 403);
    assert.equal(opened, false);
    assert.equal(errored, true);
  } finally { client.dispose(); }

  const liveGw = await startMock3VerGateway('v1.1.2');
  const tmpDir = makeTempDir('compat1d-r2-relay-neg-');
  const fakeSidecar = path.join(tmpDir, 'sidecar.bin');
  fs.writeFileSync(fakeSidecar, 'stub', 'utf8');
  try {
    const closedPort = await getClosedLoopbackPort();
    const baseEnv = { COMPAT_MATRIX_URL_V112: liveGw.url, COMPAT_MATRIX_PASS_V112: liveGw.password };
    const missingSess = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=ws://127.0.0.1:${closedPort}`], baseEnv);
    assert.equal(missingSess.exitCode, EXIT_CODES.CONFIG_ERROR);

    const sessionJson = JSON.stringify({ 'v1.1.2': { instanceId: 'inst_refuse_pop', clientPrivKeyHex: Buffer.from(clientKp.privateKeyRaw).toString('hex'), clientPubKeyHex: Buffer.from(clientKp.publicKeyRaw).toString('hex'), gwPubKeyHex: Buffer.from(gwKp.publicKeyRaw).toString('hex'), popTicketHex: '01020304' } });
    const refusedPop = await runCompatMatrix(['--mode=live', '--versions=v1.1.2', '--relay-mode=direct-and-relay', `--plugin-dir=${tmpDir}`, `--sidecar-bin=${fakeSidecar}`, `--relay-pop-url=ws://127.0.0.1:${closedPort}`], { ...baseEnv, COMPAT_MATRIX_RELAY_SESSION_JSON: sessionJson });
    assert.equal(refusedPop.exitCode, EXIT_CODES.PROBE_FAIL);
    assert.equal(refusedPop.report.checks[0].direct.ok, true);
    assert.equal(refusedPop.report.checks[0].relay.ok, false);
  } finally { await liveGw.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); }
});

test('OFF-1D-09: runner offline pass, strict URL protocol validation (exit 2), and complete output/error redaction', async () => {
  const tmpDir = makeTempDir('compat1d-r2-report-');
  const reportPath = path.join(tmpDir, 'report.json');
  try {
    const okRun = await runCompatMatrix(['--mode=offline', `--report-out=${reportPath}`], {});
    assert.equal(okRun.exitCode, EXIT_CODES.OK);
    assert.equal(okRun.report.ok, true);
    assert.equal(fs.existsSync(reportPath), true);
  } finally { fs.rmSync(tmpDir, { recursive: true, force: true }); }

  const secretTicket = 'SECRET_POP_QUERY_TICKET_999';
  const badPop = await runCompatMatrix(['--mode=offline', '--relay-mode=direct-and-relay', '--plugin-dir=/tmp', '--sidecar-bin=/tmp', `--relay-pop-url=https://pop.example/?ticket=${secretTicket}`], {});
  assert.equal(badPop.exitCode, EXIT_CODES.CONFIG_ERROR);
  assert.equal(badPop.error.includes(secretTicket), false);

  const badGw = await runCompatMatrix(['--mode=live', '--versions=v1.1.2'], { COMPAT_MATRIX_URL_V112: `ftp://gw.example/?token=${secretTicket}`, COMPAT_MATRIX_PASS_V112: 'pw' });
  assert.equal(badGw.exitCode, EXIT_CODES.CONFIG_ERROR);
  assert.equal(badGw.error.includes(secretTicket), false);
  assert.throws(() => parseMatrixConfig(['--unknown-flag=1'], {}, DEFAULT_FLUX_ROOT), /Unknown flag/);

  const synthHost = ['203', '0', '113', '42'].join('.');
  const hexKey = 'a'.repeat(64);
  const redacted = sanitizeMatrixReport({
    popTicket: 'pt_secret', wsTicket: 'wt_secret', clientPrivKey: hexKey, private_key: hexKey,
    nested: [{ url: `wss://${synthHost}:14443/ws?ticket=abc123&k=1`, note: `Bearer tok_xyz hf_pre_abc ${hexKey} 127.0.0.1:18712` }],
  });
  assert.equal(redacted.popTicket, '<REDACTED>');
  assert.equal(redacted.wsTicket, '<REDACTED>');
  assert.equal(redacted.clientPrivKey, '<REDACTED>');
  assert.equal(redacted.private_key, '<REDACTED>');
  assert.equal(redacted.nested[0].url.includes(synthHost), false);
  assert.equal(redacted.nested[0].url.includes('14443'), false);
  assert.equal(redacted.nested[0].url.includes('abc123'), false);
  assert.equal(redacted.nested[0].note.includes(hexKey), false);
  assert.equal(redacted.nested[0].note.includes('127.0.0.1:18712'), true);
  assert.equal(sanitizeErrorText(`fail at ${synthHost}:2222?password=mysecret`).includes('2222'), false);
});

test('OFF-1D-10: compatibility matrix runbook doc covers 3 versions, in_process, .bin stream 415, fixtures & zero secrets', () => {
  const docPath = path.join(REPO_ROOT, 'docs/testing/hermes-3-version-compat-matrix.md');
  assert.equal(fs.existsSync(docPath), true);
  const text = fs.readFileSync(docPath, 'utf8');
  for (const marker of ['v0.22.5', 'v1.0.7', 'v1.1.2', 'plugins.isolation: in_process', 'compat-matrix-runner.mjs', '--relay-session-file', '415']) {
    assert.ok(text.includes(marker), `Runbook doc must reference "${marker}"`);
  }
  const ipMatches = text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || [];
  for (const ip of ipMatches) assert.ok(ip === '127.0.0.1' || ip === '0.0.0.0', `Non-loopback IP in runbook: ${ip}`);
  assert.equal(/\bhf_pre_[A-Za-z0-9_-]+/.test(text), false);
  assert.equal(/\bBearer\s+(?!<REDACTED>|tokens?\b)[A-Za-z0-9._~+/=-]+/i.test(text), false);
});
