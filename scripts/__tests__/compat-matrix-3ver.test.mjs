/**
 * Offline 3-version Hermes Agent compatibility matrix contract & integration suite (OFF-1D-01..OFF-1D-10).
 * Runs deterministically on Linux & Windows CI with zero VPS SSH, zero external network, and zero skips.
 * (scripts/__tests__/compat-matrix-3ver.test.mjs)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_FLUX_ROOT,
  EXIT_CODES,
  parseMatrixConfig,
  sanitizeMatrixReport,
} from '../e2e/compat-matrix/config.mjs';
import {
  startMock3VerGateway,
  startMockProxyAndHitCounter,
} from '../e2e/compat-matrix/mock-3ver-gateways.mjs';
import {
  buildMultipartWavPayload,
  createDeterministicWav,
  loadClientModules,
  runProxyBoundaryProbes,
  runVersionProbes,
} from '../e2e/compat-matrix/probes.mjs';
import { runCompatMatrix } from '../e2e/compat-matrix-runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../..');

function makeTempDir(prefix) {
  const base =
    process.platform === 'win32' && fs.existsSync('D:\\')
      ? path.join('D:\\', 'tmp')
      : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

let cachedModules = null;
async function getModules() {
  if (!cachedModules) {
    cachedModules = await loadClientModules(REPO_ROOT, { require1b: false });
  }
  return cachedModules;
}

test('OFF-1D-01: 3-version unauth->auth /api/status, install_id backfill, and MultiGatewayAggregator collisions', async () => {
  const modules = await getModules();
  const authHandler = modules.desktop.ipcHandlers.get('gateway:authenticate');
  assert.equal(typeof authHandler, 'function');

  for (const version of ['v0.22.5', 'v1.0.7', 'v1.1.2']) {
    const gw = await startMock3VerGateway(version);
    try {
      const unauth = await (await fetch(`${gw.url}/api/status`)).json();
      const expectedKeys = version === 'v0.22.5' ? 31 : version === 'v1.0.7' ? 11 : 12;
      assert.equal(Object.keys(unauth).length, expectedKeys);
      if (version === 'v0.22.5') {
        assert.equal(unauth.install_id, gw.installId);
      } else {
        assert.equal(unauth.install_id, undefined);
      }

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
    } finally {
      await gw.close();
    }
  }
});

test('OFF-1D-02: GatewayConnectionPool route switch reset and merge-safe fixed missing-1B fixture under --require-1b', async () => {
  const modules = await getModules();
  const pool = new modules.core.GatewayConnectionPool({
    createClient: (wsUrl) => ({
      url: wsUrl,
      connect() {},
      disconnect() {},
      onEvent: () => () => {},
      onStatusChange: () => () => {},
      getSocketGeneration: () => 1,
      setTicket() {},
      setWsOrigin() {},
    }),
  });
  pool.addGateway({
    id: 'gw-switch',
    name: 'Switch',
    url: 'http://127.0.0.1:18712',
    routeKind: 'direct',
    enabled: true,
  });
  const slotBefore = pool.getSlot('gw-switch');
  assert.ok(slotBefore);
  slotBefore.ticket = 'stale-ticket';
  slotBefore.activeRouteKind = 'direct';

  pool.updateGatewayConfig('gw-switch', {
    url: 'https://inst_switch.relay.hermes.internal',
    routeKind: 'relay',
  });
  const slotAfter = pool.getSlot('gw-switch');
  assert.equal(slotAfter.ticket, undefined, 'Route switch must clear stale ticket');
  assert.equal(slotAfter.activeRouteKind, undefined, 'Route switch must clear prior activeRouteKind');
  assert.equal(slotAfter.connected, false);
  pool.removeGateway('gw-switch');

  // Fixed missing-1B fixture directory (independent of whether PR #119 has merged into main)
  const fixtureRoot = makeTempDir('compat-missing-1b-');
  try {
    const coreDist = path.join(fixtureRoot, 'packages/core/dist');
    fs.mkdirSync(coreDist, { recursive: true });
    fs.writeFileSync(
      path.join(coreDist, 'index.js'),
      [
        'export function aggregateMultiGatewaySnapshots() { return {}; }',
        'export function reduceGatewayEvent() { return {}; }',
        'export function parseGatewayReadyParams() { return {}; }',
        'export class HermesGatewayClient {}',
        'export class GatewayConnectionPool {}',
        'export class RelayTunnelClient {}',
        'export function resumeSessionAfterMigration() { return []; }',
      ].join('\n'),
      'utf8',
    );
    const res = await runCompatMatrix(['--mode=offline', '--require-1b', `--flux-root=${fixtureRoot}`], {});
    assert.equal(res.exitCode, EXIT_CODES.CONFIG_ERROR);
    assert.equal(res.report.errorCode, 'MISSING_1B_EXPORTS');
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('OFF-1D-03: v0.22.5 legacy REST fixes, -32601 client.hello, and raw 4-key gateway.ready', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v0.22.5');
  try {
    const result = await runVersionProbes({
      version: 'v0.22.5',
      baseUrl: gw.url,
      username: gw.username,
      password: gw.password,
      modules,
    });
    assert.equal(result.ok, true);
    assert.equal(result.wsReadyKeys, 4);
    assert.equal(result.installIdPresent, true);
    assert.equal(result.streaming, null);
  } finally {
    await gw.close();
  }
});

test('OFF-1D-04: v1.0.7 Origin write guard, continuity 400 strip, fs/rename 200/409, and client.hello 4001', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v1.0.7');
  try {
    const badOrigin = await fetch(`${gw.url}/auth/password-login`, {
      method: 'POST',
      headers: { origin: 'http://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ username: gw.username, password: gw.password }),
    });
    assert.equal(badOrigin.status, 403, 'v1.0.7 must reject mismatched Origin on password-login');

    const result = await runVersionProbes({
      version: 'v1.0.7',
      baseUrl: gw.url,
      username: gw.username,
      password: gw.password,
      modules,
    });
    assert.equal(result.ok, true);
    assert.equal(result.wsReadyKeys, 10);
    assert.equal(result.streaming?.sha256Match, true);
  } finally {
    await gw.close();
  }
});

test('OFF-1D-05: v1.1.2 memory/pending, revoked 409, skills.sh 400, 12-key gateway.ready, and non-empty seq resume', async () => {
  const modules = await getModules();
  const gw = await startMock3VerGateway('v1.1.2');
  try {
    const result = await runVersionProbes({
      version: 'v1.1.2',
      baseUrl: gw.url,
      username: gw.username,
      password: gw.password,
      modules,
      onEmitGapEvents: (sid) => {
        gw.emitSessionEvent(sid, { seq: 2, eventId: 'ev-2', kind: 'message.delta', payload: { text: 'gap-2' } });
        gw.emitSessionEvent(sid, { seq: 3, eventId: 'ev-3', kind: 'message.delta', payload: { text: 'gap-3' } });
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.wsReadyKeys, 12);
    assert.deepEqual(result.resumedSeqs, [1, 2, 3]);
  } finally {
    await gw.close();
  }
});

test('OFF-1D-06: v1.1.2 .wav Uint8Array multipart upload, matched-query ticket/stream Range 206/416, and .bin 415', async () => {
  const gw = await startMock3VerGateway('v1.1.2');
  try {
    const login = await fetch(`${gw.url}/auth/password-login`, {
      method: 'POST',
      headers: { origin: gw.url, 'content-type': 'application/json' },
      body: JSON.stringify({ username: gw.username, password: gw.password }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie()[0].split(';')[0];

    const wav = createDeterministicWav(64 * 1024);
    const part = buildMultipartWavPayload(wav.bytes, 'file', 'clip.wav');
    const up = await fetch(`${gw.url}/api/chat/file-upload`, {
      method: 'POST',
      headers: { origin: gw.url, cookie, 'content-type': part.contentType },
      body: part.body,
    });
    assert.equal(up.status, 200);
    const { path: storedPath } = await up.json();

    const tRes = await fetch(`${gw.url}/api/files/ticket`, {
      method: 'POST',
      headers: { origin: gw.url, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ route: 'stream', path: storedPath }),
    });
    const { ticket } = await tRes.json();

    // Extra unmatched query param must fail closed (403)
    const mismatched = await fetch(
      `${gw.url}/api/files/stream?${new URLSearchParams({ path: storedPath, ticket, profile: 'extra' })}`,
    );
    assert.equal(mismatched.status, 403);

    const streamUrl = `${gw.url}/api/files/stream?${new URLSearchParams({ path: storedPath, ticket })}`;
    const p1 = await fetch(streamUrl, { headers: { range: 'bytes=0-32767' } });
    const p2 = await fetch(streamUrl, { headers: { range: `bytes=32768-${wav.bytes.length - 1}` } });
    assert.equal(p1.status, 206);
    assert.equal(p2.status, 206);
    const sha = crypto
      .createHash('sha256')
      .update(Buffer.concat([Buffer.from(await p1.arrayBuffer()), Buffer.from(await p2.arrayBuffer())]))
      .digest('hex');
    assert.equal(sha, wav.sha256);

    const r416 = await fetch(streamUrl, { headers: { range: 'bytes=999999-1000000' } });
    assert.equal(r416.status, 416);
  } finally {
    await gw.close();
  }
});

test('OFF-1D-07: injectable mock proxy boundary probes pass on strict proxy and fail on faulty proxy', async () => {
  const strictProxy = await startMockProxyAndHitCounter();
  try {
    const res = await runProxyBoundaryProbes({
      proxyUrl: strictProxy.proxyUrl,
      getStats: strictProxy.getStats,
    });
    assert.equal(res.redirectTargetHits, 0);
    assert.equal(res.leakedSetCookies, 0);
    assert.equal(res.loginIdPassthrough, true);
  } finally {
    await strictProxy.close();
  }

  const leakyCookieProxy = await startMockProxyAndHitCounter({ leakSetCookie: true });
  try {
    await assert.rejects(
      () => runProxyBoundaryProbes({ proxyUrl: leakyCookieProxy.proxyUrl, getStats: leakyCookieProxy.getStats }),
      /strip upstream Set-Cookie/,
    );
  } finally {
    await leakyCookieProxy.close();
  }

  const followRedirProxy = await startMockProxyAndHitCounter({ followRedirect: true });
  try {
    await assert.rejects(
      () => runProxyBoundaryProbes({ proxyUrl: followRedirProxy.proxyUrl, getStats: followRedirProxy.getStats }),
      /302 redirect must map to 502/,
    );
    assert.ok(followRedirProxy.getStats().redirectTargetHits > 0);
  } finally {
    await followRedirProxy.close();
  }
});

test('OFF-1D-08: forbidden path fault detection + real RelayTunnelClient binary peer WsOpenAck status 403', async () => {
  const leakyForbiddenProxy = await startMockProxyAndHitCounter({ allowForbiddenPath: true });
  try {
    await assert.rejects(
      () => runProxyBoundaryProbes({ proxyUrl: leakyForbiddenProxy.proxyUrl, getStats: leakyForbiddenProxy.getStats }),
      /Forbidden path.*must return 403/,
    );
    assert.ok(leakyForbiddenProxy.getStats().upstreamForbiddenHits > 0);
  } finally {
    await leakyForbiddenProxy.close();
  }

  // Real RelayTunnelClient against an in-process Noise_IK binary peer asserting decoded WsOpenAck.status === 403
  const { core } = await getModules();
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const sha = async (d) => new Uint8Array(await subtle.digest('SHA-256', toAb(d)));
  const hk2 = async (ck, ikm) => {
    const prkKey = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const prk = new Uint8Array(await subtle.sign('HMAC', prkKey, toAb(ikm)));
    const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
    const t2In = new Uint8Array(t1.length + 1);
    t2In.set(t1);
    t2In[t1.length] = 2;
    const t2 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)));
    return [t1, t2];
  };
  const aesEnc = async (k, n, ad, pt) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['encrypt']);
    return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(pt)));
  };
  const aesDec = async (k, n, ad, ct) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['decrypt']);
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(ct)));
  };

  const clientKp = await core.generateX25519KeyPairRaw();
  const gwKp = await core.generateX25519KeyPairRaw();
  let observedAckStatus = 0;

  const client = new core.RelayTunnelClient({
    instanceId: 'inst_off08',
    popWsUrl: 'ws://127.0.0.1:1',
    popTicket: Uint8Array.of(1, 2, 3),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    transportFactory: () => {
      let onMsg = () => {};
      let respSend = null;
      let respRecv = null;
      const respParser = new core.YamuxParser();
      let queue = Promise.resolve();
      return {
        sendBinary: (raw) => {
          queue = queue.then(async () => {
            const tf = core.decodeTunnelFrame(raw);
            if (tf.body?.kind === 'authHello') {
              onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'authAck', value: { ok: true, popId: 'p1', errorCode: '' } } }));
            } else if (tf.body?.kind === 'connectReq') {
              onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'connectAck', value: { ok: true, errorCode: '' } } }));
            } else if (tf.body?.kind === 'noiseData' && !respSend) {
              const msg1 = tf.body.value.ciphertext;
              const re = msg1.subarray(0, 32);
              const encS = msg1.subarray(32, 80);
              const encP1 = msg1.subarray(80, 96);
              const prologue = core.encodeCanonicalPrologue({
                version: '1',
                instanceId: 'inst_off08',
                clientPubKey: clientKp.publicKeyRaw,
                gwPubKey: gwKp.publicKeyRaw,
                tunnelKind: 'client_admin',
              });
              const h0 = new Uint8Array(32);
              h0.set(core.NOISE_PROTOCOL_NAME);
              let ck = Uint8Array.from(h0);
              let h = await sha(Uint8Array.from([...h0, ...prologue]));
              h = await sha(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
              h = await sha(Uint8Array.from([...h, ...re]));
              let k;
              [ck, k] = await hk2(ck, await core.x25519DhRaw(gwKp.privateKeyRaw, re));
              const sI = await aesDec(k, core.encodeNoiseNonce(0n), h, encS);
              h = await sha(Uint8Array.from([...h, ...encS]));
              [ck, k] = await hk2(ck, await core.x25519DhRaw(gwKp.privateKeyRaw, sI));
              await aesDec(k, core.encodeNoiseNonce(0n), h, encP1);
              h = await sha(Uint8Array.from([...h, ...encP1]));
              const eR = await core.generateX25519KeyPairRaw();
              h = await sha(Uint8Array.from([...h, ...eR.publicKeyRaw]));
              [ck, k] = await hk2(ck, await core.x25519DhRaw(eR.privateKeyRaw, re));
              [ck, k] = await hk2(ck, await core.x25519DhRaw(eR.privateKeyRaw, sI));
              const encP2 = await aesEnc(k, core.encodeNoiseNonce(0n), h, new Uint8Array(0));
              const [cI2R, cR2I] = await hk2(ck, new Uint8Array(0));
              respRecv = new core.NoiseCipherState(cI2R);
              respSend = new core.NoiseCipherState(cR2I);
              const msg2 = new Uint8Array(48);
              msg2.set(eR.publicKeyRaw, 0);
              msg2.set(encP2, 32);
              onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: msg2 } } }));
            } else if (tf.body?.kind === 'noiseData' && respRecv) {
              const pt = await respRecv.decrypt(tf.body.value.ciphertext);
              for (const yf of respParser.push(pt)) {
                if (yf.frameType !== core.YAMUX_TYPE_DATA) continue;
                for (const sf of new core.SubstreamFrameAccumulator().push(yf.data)) {
                  if (sf.payload?.kind === 'wsOpen' && sf.payload.value.path === '/api/plugins/kanban/events') {
                    const ackFrame = {
                      payload: { kind: 'wsOpenAck', value: { ok: false, status: 403, errorMessage: 'forbidden ws path' } },
                    };
                    const lp = core.encodeLengthPrefixedSubstream(ackFrame);
                    const decoded = core.decodeSubstreamFrame(lp.subarray(4));
                    observedAckStatus = decoded.payload?.kind === 'wsOpenAck' ? decoded.payload.value.status : 0;
                    const ct = await respSend.encrypt(
                      core.encodeYamuxFrame({
                        frameType: core.YAMUX_TYPE_DATA,
                        flags: core.YAMUX_FLAG_FIN,
                        streamId: yf.streamId,
                        length: 0,
                        data: lp,
                      }),
                    );
                    onMsg(core.encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct } } }));
                  }
                }
              }
            }
          });
        },
        close: () => {},
        onOpen: (h) => {
          queueMicrotask(() => h());
          return () => {};
        },
        onBinaryMessage: (h) => {
          onMsg = h;
          return () => {};
        },
        onClose: () => () => {},
        onError: () => () => {},
      };
    },
  });

  try {
    const sock = client.openRpcSocket('/api/plugins/kanban/events', '');
    let opened = false;
    let errored = false;
    await new Promise((resolve) => {
      sock.onopen = () => {
        opened = true;
      };
      sock.onerror = () => {
        errored = true;
      };
      sock.onclose = () => resolve();
    });
    assert.equal(observedAckStatus, 403, 'Decoded WsOpenAck.status must be 403');
    assert.equal(opened, false, 'Rejected WS must never emit onopen');
    assert.equal(errored, true, 'Rejected WS must emit onerror before close');
  } finally {
    client.dispose();
  }
});

test('OFF-1D-09: runner offline pass, fail-closed live/relay/version config (exit 2), and secret redaction', async () => {
  const tmpDir = makeTempDir('compat-runner-out-');
  const reportPath = path.join(tmpDir, 'report.json');
  try {
    const okRun = await runCompatMatrix(['--mode=offline', `--report-out=${reportPath}`], {});
    assert.equal(okRun.exitCode, EXIT_CODES.OK);
    assert.equal(okRun.report.ok, true);
    assert.equal(okRun.report.checks.length, 4);
    assert.equal(fs.existsSync(reportPath), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const missingLive = await runCompatMatrix(['--mode=live'], {});
  assert.equal(missingLive.exitCode, EXIT_CODES.CONFIG_ERROR);

  const missingRelay = await runCompatMatrix(['--mode=offline', '--relay-mode=direct-and-relay'], {});
  assert.equal(missingRelay.exitCode, EXIT_CODES.CONFIG_ERROR);

  const badVer = await runCompatMatrix(['--mode=offline', '--versions=v9.9.9'], {});
  assert.equal(badVer.exitCode, EXIT_CODES.CONFIG_ERROR);

  assert.throws(() => parseMatrixConfig(['--unknown-flag=1'], {}, DEFAULT_FLUX_ROOT), /Unknown flag/);

  const redacted = sanitizeMatrixReport({
    password: 'top-secret-password',
    cookie: 'hermes_session=abc123',
    ticket: 'tkt_live_999',
    note: 'host 203.0.113.42 Bearer tok_xyz hf_pre_secret99 ?ticket=abc&foo=1 127.0.0.1',
  });
  assert.equal(redacted.password, '<REDACTED>');
  assert.equal(redacted.cookie, '<REDACTED>');
  assert.equal(redacted.ticket, '<REDACTED>');
  assert.equal(redacted.note.includes('203.0.113.42'), false);
  assert.equal(redacted.note.includes('tok_xyz'), false);
  assert.equal(redacted.note.includes('hf_pre_secret99'), false);
  assert.equal(redacted.note.includes('ticket=abc'), false);
  assert.equal(redacted.note.includes('127.0.0.1'), true);
});

test('OFF-1D-10: compatibility matrix runbook doc exists, covers 3 versions & in_process, and has zero raw secrets', () => {
  const docPath = path.join(REPO_ROOT, 'docs/testing/hermes-3-version-compat-matrix.md');
  assert.equal(fs.existsSync(docPath), true, 'docs/testing/hermes-3-version-compat-matrix.md must exist');
  const text = fs.readFileSync(docPath, 'utf8');
  for (const marker of ['v0.22.5', 'v1.0.7', 'v1.1.2', 'plugins.isolation: in_process', 'compat-matrix-runner.mjs']) {
    assert.ok(text.includes(marker), `Runbook doc must reference "${marker}"`);
  }
  const ipMatches = text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || [];
  for (const ip of ipMatches) {
    assert.ok(ip === '127.0.0.1' || ip === '0.0.0.0', `Runbook must not contain non-loopback IP: ${ip}`);
  }
  assert.equal(/\bhf_pre_[A-Za-z0-9_-]+/.test(text), false);
  assert.equal(/\bBearer\s+(?!<REDACTED>)[A-Za-z0-9._~+/=-]+/i.test(text), false);
});
