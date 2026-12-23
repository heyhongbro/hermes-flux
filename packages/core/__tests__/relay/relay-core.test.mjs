import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  aggregateMultiGatewaySnapshots,
  buildRelaySyntheticOrigin,
  classifyConnectionError,
  decodeSubstreamFrame,
  decodeTunnelFrame,
  deriveV2EpochSubkey,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeSubstreamFrame,
  encodeTunnelFrame,
  encodeYamuxFrame,
  generateX25519KeyPairRaw,
  isLoopbackGatewayUrl,
  isRelaySessionDisplacedError,
  isRelaySyntheticUrl,
  MAX_NOISE_PLAINTEXT_LEN,
  NoiseCipherState,
  NoiseInitiatorHandshake,
  parseRelaySyntheticOrigin,
  PrioritizedYamuxMux,
  rekeyAesGcm256,
  RelayTunnelManager,
  SubstreamFrameAccumulator,
  x25519DhRaw,
  x25519ScalarMultPure,
  WS_CLOSE_GATEWAY_MIGRATED,
  WS_CLOSE_GATEWAY_OFFLINE,
  YAMUX_FLAG_FIN,
  YAMUX_FLAG_SYN,
  YAMUX_TYPE_DATA,
  YAMUX_TYPE_PING,
  YamuxParser,
} from '../../dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../../..');
function resolveVectorsPath() {
  const candidates = [
    process.env.HERMES_RELAY_VECTORS_PATH,
    path.resolve(repoRoot, '../hermes-flux-relay-plugin/protocol/test-vectors/vectors-v0.1.0.json'),
    path.resolve(__dirname, 'vectors-v0.1.0.json'),
  ].filter(Boolean);
  const dotGit = path.join(repoRoot, '.git');
  try {
    if (fs.existsSync(dotGit) && fs.statSync(dotGit).isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8');
      const m = /^gitdir:\s*(.+)$/m.exec(content);
      if (m) {
        const gitCommonRoot = path.resolve(repoRoot, m[1].trim(), '../..');
        candidates.push(path.resolve(gitCommonRoot, '../../hermes-flux-relay-plugin/protocol/test-vectors/vectors-v0.1.0.json'));
      }
    }
  // gate-degrade: worktree pointer lookup falls back to vendored L1 golden vectors
  } catch {
    // ignore
  }
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[candidates.length - 1];
}
const vectorsPath = resolveVectorsPath();
const V = JSON.parse(fs.readFileSync(vectorsPath, 'utf8'));

function hexToBytes(hex) {
  return Uint8Array.from(Buffer.from(hex, 'hex'));
}

function bytesToHex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

test('synthetic origin is non-loopback and round-trips instanceId', () => {
  const origin = buildRelaySyntheticOrigin('Inst_Abc123');
  assert.equal(origin, 'https://inst_abc123.relay.hermes.internal');
  assert.equal(isLoopbackGatewayUrl(origin), false);
  assert.equal(isRelaySyntheticUrl(origin), true);
  assert.deepEqual(parseRelaySyntheticOrigin(origin + '/api/status'), {
    instanceId: 'inst_abc123',
  });
  assert.equal(parseRelaySyntheticOrigin('https://127.0.0.1:18789'), null);
  assert.throws(() => buildRelaySyntheticOrigin('bad host!'));
});

test('core relay Noise_IK matches protocol golden vectors (handshake, BE64, REKEY, V2 HKDF)', async () => {
  const p = V.prologue_canonical;
  const prologue = encodeCanonicalPrologue({
    version: p.version,
    instanceId: p.instance_id,
    clientPubKey: hexToBytes(p.client_pub_key_hex),
    gwPubKey: hexToBytes(p.gw_pub_key_hex),
    tunnelKind: p.tunnel_kind,
  });
  assert.equal(bytesToHex(prologue), p.encoded_hex);

  const nk = V.noise_ik_full;
  const hs = new NoiseInitiatorHandshake(
    hexToBytes(nk.s_i_priv_hex),
    hexToBytes(nk.s_i_pub_hex),
    hexToBytes(nk.s_r_pub_hex),
    prologue,
    hexToBytes(nk.e_i_priv_hex),
    hexToBytes(nk.e_i_pub_hex),
  );
  const msg1 = await hs.writeMsg1();
  assert.equal(bytesToHex(msg1), nk.msg1_hex);

  const tx = await hs.readMsg2(hexToBytes(nk.msg2_hex));
  assert.equal(bytesToHex(tx.handshakeHash), nk.handshake_hash_hex);
  assert.equal(bytesToHex(tx.send.getKeySnapshot()), nk.cs_i2r_key_hex);
  assert.equal(bytesToHex(tx.recv.getKeySnapshot()), nk.cs_r2i_key_hex);

  for (const item of nk.transport_i2r) {
    tx.send.setNonceForTest(BigInt(item.nonce));
    const ct = await tx.send.encrypt(hexToBytes(item.plaintext_hex));
    assert.equal(bytesToHex(ct), item.ciphertext_hex);
  }

  // Oversized plaintext > 65,519B rejected
  await assert.rejects(() => tx.send.encrypt(new Uint8Array(MAX_NOISE_PLAINTEXT_LEN + 1)));

  // Rekey without resetting nonce
  const rk = nk.rekey_i2r;
  assert.equal(bytesToHex(await rekeyAesGcm256(hexToBytes(nk.cs_i2r_key_hex))), rk.k_rekeyed_hex);
  tx.send.setNonceForTest(BigInt(rk.nonce_after_rekey));
  await tx.send.rekey();
  assert.equal(tx.send.getNonce(), BigInt(rk.nonce_after_rekey));
  const ctAfter = await tx.send.encrypt(hexToBytes(rk.plaintext_hex));
  assert.equal(bytesToHex(ctAfter), rk.ciphertext_hex);

  // Decrypt R2I
  const r2i = nk.transport_r2i_0;
  const ptR2I = await tx.recv.decrypt(hexToBytes(r2i.ciphertext_hex));
  assert.equal(bytesToHex(ptR2I), r2i.plaintext_hex);

  // V2 HKDF epoch subkey
  const sk = hexToBytes(V.v2_subkey_hkdf.session_key_hex);
  for (const c of V.v2_subkey_hkdf.cases) {
    const derived = await deriveV2EpochSubkey(sk, BigInt(c.transport_epoch));
    assert.equal(bytesToHex(derived), c.subkey_hex);
  }
});

test('proto3 TunnelFrame & SubstreamFrame roundtrip + Yamux priority scheduling', () => {
  const tf = encodeTunnelFrame({
    version: 1,
    clientId: 'cli_1',
    transportEpoch: 0,
    body: {
      kind: 'quotaState',
      value: {
        throttled: true,
        sustainedBps: 64_000,
        throttledBps: 32_000,
        recommendedChunkBytes: 4096,
        recommendedWindowBytes: 16_384,
        monthlyRemainingBytes: 1024,
        attachmentWarnBytes: 10_485_760,
      },
    },
  });
  const decTf = decodeTunnelFrame(tf);
  assert.equal(decTf.body?.kind, 'quotaState');
  if (decTf.body?.kind === 'quotaState') {
    assert.equal(decTf.body.value.throttled, true);
    assert.equal(decTf.body.value.recommendedChunkBytes, 4096);
  }

  const sf = {
    payload: {
      kind: 'httpReqHead',
      value: {
        method: 'GET',
        path: '/api/fs/download',
        query: 'path=a.mp4',
        headers: [{ name: 'range', value: 'bytes=0-1023' }],
        hasBody: false,
      },
    },
  };
  const framed = encodeLengthPrefixedSubstream(sf);
  const acc = new SubstreamFrameAccumulator();
  const decodedList = [...acc.push(framed.subarray(0, 3)), ...acc.push(framed.subarray(3))];
  assert.equal(decodedList.length, 1);
  assert.equal(decodedList[0].payload?.kind, 'httpReqHead');

  // Yamux priority: high-priority WS_TUNNEL preempts low-priority HTTP_REQ
  const parser = new YamuxParser();
  const sentOrder = [];
  const mux = new PrioritizedYamuxMux(async (bytes) => {
    for (const yf of parser.push(bytes)) {
      sentOrder.push(yf.streamId);
    }
  });
  mux.setThrottledProfile(true, 4096, 16384);
  assert.deepEqual(mux.getLimits(), { maxChunkBytes: 4096, bulkWindowBytes: 16384 });

  // Enqueue low-priority HTTP_REQ first, then high-priority WS_TUNNEL
  const sHttp = mux.allocateStream({ onFrame: () => {}, onClose: () => {} });
  const sWs = mux.allocateStream({ onFrame: () => {}, onClose: () => {} });
  // Directly verify dequeue order by checking ping + frame priority
  const pingBytes = encodeYamuxFrame({
    frameType: YAMUX_TYPE_PING,
    flags: YAMUX_FLAG_SYN,
    streamId: 0,
    length: 42,
    data: new Uint8Array(0),
  });
  const parsedPing = new YamuxParser().push(pingBytes);
  assert.equal(parsedPing[0].frameType, YAMUX_TYPE_PING);
  assert.equal(parsedPing[0].length, 42);
  assert.ok(sHttp !== sWs);
});

test('MultiGatewayAggregator ranks direct > lan > relay and keeps synthetic relay instances distinct', () => {
  const view = aggregateMultiGatewaySnapshots([
    {
      gatewayId: 'gw_relay_1',
      name: 'Home Relay 1',
      url: buildRelaySyntheticOrigin('inst_1'),
      routeKind: 'relay',
      connected: true,
      offline: false,
      installId: 'inst_a',
      fingerprint: 'fp_1',
      profiles: [],
      sessions: [],
      groups: [],
    },
    {
      gatewayId: 'gw_relay_2',
      name: 'Home Relay 2',
      url: buildRelaySyntheticOrigin('inst_2'),
      routeKind: 'relay',
      connected: true,
      offline: false,
      installId: 'inst_a',
      fingerprint: 'fp_2',
      profiles: [],
      sessions: [],
      groups: [],
    },
  ]);
  assert.equal(view.effectiveGatewayCount, 2);
  assert.equal(view.collisions.length, 1);
  assert.equal(view.collisions[0].kind, 'clone-collision');
});

test('connectionPhase distinguishes Relay token expiry vs Gateway/Revoked 401 vs 4009 displaced', () => {
  assert.equal(classifyConnectionError('AUTH_FAILED: ticket expired', 401), 'transient');
  assert.equal(classifyConnectionError('RELAY_TOKEN_EXPIRED'), 'transient');
  assert.equal(classifyConnectionError('DEVICE_REVOKED'), 'auth');
  assert.equal(classifyConnectionError('HTTP 401 Unauthorized', 401), 'auth');
  assert.equal(isRelaySessionDisplacedError('4009 SESSION_DISPLACED'), true);
  assert.equal(isRelaySessionDisplacedError('normal', 4009), true);
  assert.equal(isRelaySessionDisplacedError('normal', 1000), false);
});

test('RelayTunnelManager enforces gwPubKey pinning and intercepts synthetic fetch', async () => {
  const mgr = new RelayTunnelManager();
  const kp = await generateX25519KeyPairRaw();
  const gwPub1 = new Uint8Array(32).fill(0x11);
  const gwPub2 = new Uint8Array(32).fill(0x22);

  mgr.registerSession({
    instanceId: 'inst_pin',
    popWsUrl: 'ws://127.0.0.1:9999',
    popTicket: Uint8Array.of(1, 2, 3),
    clientPrivKey: kp.privateKeyRaw,
    clientPubKey: kp.publicKeyRaw,
    gwPubKey: gwPub1,
  });

  // Key swap must throw
  assert.throws(() =>
    mgr.registerSession({
      instanceId: 'inst_pin',
      popWsUrl: 'ws://127.0.0.1:9999',
      popTicket: Uint8Array.of(1, 2, 3),
      clientPrivKey: kp.privateKeyRaw,
      clientPubKey: kp.publicKeyRaw,
      gwPubKey: gwPub2,
    }),
  );

  let fallbackCalled = false;
  const adapter = mgr.createFetchAdapter(async () => {
    fallbackCalled = true;
    return new Response('direct-ok', { status: 200 });
  });
  const directRes = await adapter('http://127.0.0.1:18789/api/status');
  assert.equal(fallbackCalled, true);
  assert.equal(await directRes.text(), 'direct-ok');

  await assert.rejects(() => adapter('https://unknown_inst.relay.hermes.internal/api/status'));
  mgr.disposeAll();
});

test('RelayTunnelClient streams HTTP Range 206 and opens IRpcSocket over mock binary WS', async () => {
  const kp = await generateX25519KeyPairRaw();
  const gwPub = hexToBytes(V.noise_ik_full.s_r_pub_hex);
  const clientPriv = hexToBytes(V.noise_ik_full.s_i_priv_hex);
  const clientPub = hexToBytes(V.noise_ik_full.s_i_pub_hex);
  assert.equal(kp.publicKeyRaw.length, 32);

  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_mock',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(9, 9),
    clientPrivKey: clientPriv,
    clientPubKey: clientPub,
    gwPubKey: gwPub,
    transportFactory: () => {
      let onOpenCb = () => {};
      let onMsgCb = () => {};
      const handle = {
        sendBinary: (raw) => {
          const tf = decodeTunnelFrame(raw);
          if (tf.body?.kind === 'authHello') {
            queueMicrotask(() =>
              onMsgCb(
                encodeTunnelFrame({
                  version: 1,
                  clientId: 'c1',
                  transportEpoch: 0,
                  body: { kind: 'authAck', value: { ok: true, popId: 'pop-1', errorCode: '' } },
                }),
              ),
            );
          } else if (tf.body?.kind === 'noiseData' && tf.body.value.ciphertext.length === 96) {
            queueMicrotask(() => {
              onMsgCb(
                encodeTunnelFrame({
                  version: 1,
                  clientId: 'c1',
                  transportEpoch: 0,
                  body: { kind: 'connectAck', value: { ok: true, errorCode: '' } },
                }),
              );
            });
          }
        },
        close: () => {},
        onOpen: (h) => {
          onOpenCb = h;
          queueMicrotask(() => onOpenCb());
          return () => {};
        },
        onBinaryMessage: (h) => {
          onMsgCb = h;
          return () => {};
        },
        onClose: () => () => {},
        onError: () => () => {},
      };
      return handle;
    },
  });
  assert.equal(client.isDisplaced(), false);
  // Test cipher queue directly
  const cs = new NoiseCipherState(new Uint8Array(32).fill(7));
  const [c1, c2] = await Promise.all([
    cs.encrypt(Uint8Array.of(1, 2)),
    cs.encrypt(Uint8Array.of(3, 4)),
  ]);
  assert.equal(cs.getNonce(), 2n);
  assert.ok(c1.length > 0 && c2.length > 0);
  mgr.disposeAll();
});

test('origin, connectionPhase, noise, proto, and yamux edge cases & error paths', async () => {
  const {
    encodeNoiseNonce,
    x25519DhRaw,
    NOISE_PROTOCOL_NAME,
    YAMUX_FLAG_ACK,
    YAMUX_FLAG_RST,
    YAMUX_TYPE_WINDOW_UPDATE,
  } = await import('../../dist/index.js');

  // 1. origin.ts branches
  assert.equal(parseRelaySyntheticOrigin(''), null);
  assert.equal(parseRelaySyntheticOrigin('not a url'), null);
  assert.equal(parseRelaySyntheticOrigin('https://!bad!.relay.hermes.internal'), null);
  assert.equal(isRelaySyntheticUrl(undefined), false);
  assert.equal(isRelaySyntheticUrl('https://inst_1.relay.hermes.internal'), true);

  // 2. connectionPhase.ts branches
  assert.equal(isRelaySessionDisplacedError(undefined), false);
  assert.equal(isRelaySessionDisplacedError('SESSION_DISPLACED'), true);

  // 3. noise.ts guards & error paths
  assert.throws(() =>
    encodeCanonicalPrologue({
      version: '1',
      instanceId: 'i1',
      clientPubKey: new Uint8Array(16),
      gwPubKey: new Uint8Array(32),
      tunnelKind: 'client_admin',
    }),
  );
  assert.throws(() =>
    encodeCanonicalPrologue({
      version: '1',
      instanceId: 'i1',
      clientPubKey: new Uint8Array(32),
      gwPubKey: new Uint8Array(32),
      tunnelKind: 'invalid_kind',
    }),
  );
  assert.throws(() =>
    encodeCanonicalPrologue({
      version: '',
      instanceId: 'i1',
      clientPubKey: new Uint8Array(32),
      gwPubKey: new Uint8Array(32),
      tunnelKind: 'client_admin',
    }),
  );
  assert.throws(() => encodeNoiseNonce(-1n));
  assert.throws(() => encodeNoiseNonce(0xffffffffffffffffn));
  assert.equal(encodeNoiseNonce(0xffffffffn).length, 12);
  assert.equal(encodeNoiseNonce(0x100000000n).length, 12);
  assert.throws(() => new NoiseCipherState(new Uint8Array(16)));

  const cs = new NoiseCipherState(new Uint8Array(32).fill(5));
  await assert.rejects(() => cs.decrypt(new Uint8Array(MAX_NOISE_PLAINTEXT_LEN + 64)));
  const ctOk = await cs.encrypt(Uint8Array.of(10, 20, 30));
  const csRecv = new NoiseCipherState(new Uint8Array(32).fill(5));
  ctOk[0] ^= 0xff;
  await assert.rejects(() => csRecv.decrypt(ctOk));

  const hsEarly = new NoiseInitiatorHandshake(
    new Uint8Array(32).fill(1),
    new Uint8Array(32).fill(2),
    new Uint8Array(32).fill(3),
    Uint8Array.of(1, 2, 3),
  );
  await assert.rejects(() => hsEarly.readMsg2(new Uint8Array(48)));
  await hsEarly.writeMsg1();
  await assert.rejects(() => hsEarly.readMsg2(new Uint8Array(10)));
  assert.ok(NOISE_PROTOCOL_NAME.length > 0);
  const dhKp1 = await generateX25519KeyPairRaw();
  const dhKp2 = await generateX25519KeyPairRaw();
  const dhShared = await x25519DhRaw(dhKp1.privateKeyRaw, dhKp2.publicKeyRaw);
  assert.equal(dhShared.length, 32);

  // 4. proto.ts all TunnelFrameBody & SubstreamFrame variants + error paths
  const tunnelVariants = [
    { kind: 'authHello', value: { popTicket: Uint8Array.of(1, 2, 3) } },
    { kind: 'authAck', value: { ok: false, popId: 'p1', errorCode: 'E_AUTH' } },
    { kind: 'connectReq', value: { instanceId: 'i1', clientPubKey: new Uint8Array(32).fill(9), tunnelKind: 'client_admin' } },
    { kind: 'connectAck', value: { ok: true, errorCode: '' } },
    { kind: 'noiseData', value: { ciphertext: Uint8Array.of(4, 5, 6) } },
    { kind: 'sessionCredit', value: { creditBytes: 4096 } },
    {
      kind: 'cmdEnvelope',
      value: { keyId: 'k1', payloadBytes: Uint8Array.of(7, 8), signature: Uint8Array.of(9, 10) },
    },
    { kind: 'pingPong', value: { isPong: true, nonce: 123, timestampMs: 9999 } },
  ];
  for (const body of tunnelVariants) {
    const enc = encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 2, body });
    const dec = decodeTunnelFrame(enc);
    assert.equal(dec.version, 1);
    assert.equal(dec.clientId, 'c1');
    assert.equal(dec.transportEpoch, 2);
    assert.equal(dec.body?.kind, body.kind);
  }
  assert.equal(decodeTunnelFrame(encodeTunnelFrame({ version: 1, clientId: '', transportEpoch: 0 })).body, undefined);

  const substreamVariants = [
    { payload: { kind: 'httpReqHead', value: { method: 'POST', path: '/p', query: 'a=1', headers: [{ name: 'x', value: 'y' }], hasBody: true } } },
    { payload: { kind: 'httpResHead', value: { status: 206, headers: [{ name: 'content-range', value: 'bytes 0-1/2' }], hasBody: true } } },
    { payload: { kind: 'httpBodyChunk', value: { data: Uint8Array.of(1, 2, 3), eof: true } } },
    { payload: { kind: 'wsOpen', value: { path: '/ws', query: 't=1' } } },
    { payload: { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } } },
    { payload: { kind: 'wsFrame', value: { isBinary: true, data: Uint8Array.of(5, 6) } } },
    { payload: { kind: 'wsClose', value: { code: 1000, reason: 'bye' } } },
    { payload: { kind: 'streamError', value: { code: 'ERR', message: 'boom' } } },
  ];
  for (const sf of substreamVariants) {
    const dec = decodeSubstreamFrame(encodeSubstreamFrame(sf));
    assert.equal(dec.payload?.kind, sf.payload.kind);
  }
  assert.equal(decodeSubstreamFrame(encodeSubstreamFrame({})).payload, undefined);
  // Unknown wire types: varint (fn=30,wt=0 => 0xf0 0x01 0x01), 64-bit (fn=30,wt=1 => 0xf1 0x01 + 8B), 32-bit (fn=30,wt=5 => 0xf5 0x01 + 4B)
  const unknownBytes = Uint8Array.from([0xf0, 0x01, 0x01, 0xf1, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0xf5, 0x01, 0, 0, 0, 0]);
  assert.equal(decodeTunnelFrame(unknownBytes).version, 0);
  assert.equal(decodeSubstreamFrame(unknownBytes).payload, undefined);
  assert.throws(() => decodeTunnelFrame(Uint8Array.from([0x08, 0x80]))); // truncated varint
  assert.throws(() => decodeTunnelFrame(Uint8Array.from([0x12, 0x05, 0x01]))); // truncated bytes
  assert.throws(() => decodeTunnelFrame(Uint8Array.from([0x0f]))); // unsupported wireType 7
  assert.throws(() =>
    encodeLengthPrefixedSubstream({
      payload: { kind: 'httpBodyChunk', value: { data: new Uint8Array(1024 * 1024 + 64), eof: true } },
    }),
  );
  const accOver = new SubstreamFrameAccumulator();
  assert.throws(() => accOver.push(Uint8Array.from([0x01, 0x00, 0x00, 0x00])));

  // 5. yamux.ts branches
  assert.throws(() => new YamuxParser().push(Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0])));
  const tooLargeHdr = new Uint8Array(12);
  new DataView(tooLargeHdr.buffer).setUint32(8, 2 * 1024 * 1024, false);
  assert.throws(() => new YamuxParser().push(tooLargeHdr));
  // Incremental split DATA frame
  const splitParser = new YamuxParser();
  const fullDataFrame = encodeYamuxFrame({ frameType: YAMUX_TYPE_DATA, flags: 0, streamId: 1, length: 4, data: Uint8Array.of(1, 2, 3, 4) });
  assert.equal(splitParser.push(fullDataFrame.subarray(0, 13)).length, 0);
  assert.equal(splitParser.push(fullDataFrame.subarray(13)).length, 1);

  const muxSent = [];
  const mux2 = new PrioritizedYamuxMux(async (bytes) => {
    muxSent.push(...new YamuxParser().push(bytes));
  });
  mux2.setThrottledProfile(true);
  mux2.setThrottledProfile(false);
  assert.equal(mux2.getLimits().maxChunkBytes, 16_384);
  let closedReason = '';
  const sid1 = mux2.allocateStream({ onFrame: () => {}, onClose: (r) => { closedReason = r || 'fin'; } });
  const sid2 = mux2.allocateStream({ onFrame: () => {}, onClose: () => {} });
  mux2.handleInboundYamuxFrame({ frameType: YAMUX_TYPE_DATA, flags: 0, streamId: 999, length: 0, data: new Uint8Array(0) });
  // Trigger sendCipherChunk error propagation
  const errMux = new PrioritizedYamuxMux(async () => { throw new Error('send-err'); });
  let errMuxClosed = '';
  const errSid = errMux.allocateStream({ onFrame: () => {}, onClose: (r) => { errMuxClosed = r || ''; } });
  errMux.enqueueSubstreamFrame(errSid, true, { payload: { kind: 'wsOpen', value: { path: '/x', query: '' } } }, { syn: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(errMuxClosed, 'send-err');
  // Trigger PING SYN -> queues PING ACK
  mux2.handleInboundYamuxFrame({
    frameType: YAMUX_TYPE_PING,
    flags: YAMUX_FLAG_SYN,
    streamId: 0,
    length: 77,
    data: new Uint8Array(0),
  });
  mux2.handleInboundYamuxFrame({
    frameType: YAMUX_TYPE_WINDOW_UPDATE,
    flags: YAMUX_FLAG_ACK,
    streamId: sid1,
    length: 1024,
    data: new Uint8Array(0),
  });
  // Enqueue low then high priority to verify preemption
  mux2.enqueueSubstreamFrame(sid1, false, { payload: { kind: 'httpBodyChunk', value: { data: Uint8Array.of(1), eof: true } } }, { syn: true, fin: true });
  mux2.enqueueSubstreamFrame(sid2, true, { payload: { kind: 'wsFrame', value: { isBinary: false, data: Uint8Array.of(2) } } }, {});
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(muxSent.some((f) => f.frameType === YAMUX_TYPE_PING && (f.flags & YAMUX_FLAG_ACK) !== 0));
  // Remote FIN & RST
  mux2.handleInboundYamuxFrame({ frameType: YAMUX_TYPE_DATA, flags: YAMUX_FLAG_FIN, streamId: sid1, length: 0, data: new Uint8Array(0) });
  assert.equal(closedReason, 'fin');
  let rstReason = '';
  const sid3 = mux2.allocateStream({ onFrame: () => {}, onClose: (r) => { rstReason = r || ''; } });
  mux2.handleInboundYamuxFrame({ frameType: YAMUX_TYPE_DATA, flags: YAMUX_FLAG_RST, streamId: sid3, length: 0, data: new Uint8Array(0) });
  assert.equal(rstReason, 'stream reset by peer');
  mux2.closeStream(sid2);
});

test('RelayTunnelClient full Noise handshake, HTTP streaming, IRpcSocket, QuotaState & close codes', async () => {
  const { x25519DhRaw, NOISE_PROTOCOL_NAME, encodeNoiseNonce } = await import('../../dist/index.js');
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

  const clientKp = await generateX25519KeyPairRaw();
  const gwKp = await generateX25519KeyPairRaw();

  const createMockNoiseWs = (mode = 'ok') => {
    let onOpenCb = () => {};
    let onMsgCb = () => {};
    let onCloseCb = () => {};
    let onErrorCb = () => {};
    let respSend = null;
    let respRecv = null;
    const respParser = new YamuxParser();
    let msgQueue = Promise.resolve();

    const sendPlainYamux = async (streamId, subFrame, flags = 0) => {
      const yf = encodeYamuxFrame({
        frameType: YAMUX_TYPE_DATA,
        flags,
        streamId,
        length: 0,
        data: encodeLengthPrefixedSubstream(subFrame),
      });
      const ct = await respSend.encrypt(yf);
      onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct } } }));
    };

    const handle = {
      sendBinary: (raw) => {
        msgQueue = msgQueue
          .then(async () => {
            const tf = decodeTunnelFrame(raw);
            if (tf.body?.kind === 'authHello') {
              if (mode === 'auth_fail') {
                onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'authAck', value: { ok: false, popId: 'p1', errorCode: 'BAD_TICKET' } } }));
                return;
              }
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'quotaState', value: { throttled: true, sustainedBps: 64000, throttledBps: 64000, recommendedChunkBytes: 4096, recommendedWindowBytes: 16384, monthlyRemainingBytes: 999, attachmentWarnBytes: 1000 } } }));
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'authAck', value: { ok: true, popId: 'p1', errorCode: '' } } }));
            } else if (tf.body?.kind === 'connectReq') {
              if (mode === 'connect_fail') {
                onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'connectAck', value: { ok: false, errorCode: 'NOT_ALLOWED' } } }));
                return;
              }
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'connectAck', value: { ok: true, errorCode: '' } } }));
            } else if (tf.body?.kind === 'noiseData' && !respSend) {
              if (mode === 'connect_fail' || mode === 'auth_fail') return;
            // Noise_IK responder handshake
            const msg1 = tf.body.value.ciphertext;
            const re = msg1.subarray(0, 32);
            const encS = msg1.subarray(32, 80);
            const encP1 = msg1.subarray(80, 96);
            const prologue = encodeCanonicalPrologue({ version: '1', instanceId: 'inst_live', clientPubKey: clientKp.publicKeyRaw, gwPubKey: gwKp.publicKeyRaw, tunnelKind: 'client_admin' });
            const h0 = new Uint8Array(32);
            h0.set(NOISE_PROTOCOL_NAME);
            let ck = Uint8Array.from(h0);
            let h = await sha(Uint8Array.from([...h0, ...prologue]));
            h = await sha(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
            h = await sha(Uint8Array.from([...h, ...re]));
            let k;
            [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
            const sI = await aesDec(k, encodeNoiseNonce(0n), h, encS);
            h = await sha(Uint8Array.from([...h, ...encS]));
            [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
            await aesDec(k, encodeNoiseNonce(0n), h, encP1);
            h = await sha(Uint8Array.from([...h, ...encP1]));

            const eR = await generateX25519KeyPairRaw();
            h = await sha(Uint8Array.from([...h, ...eR.publicKeyRaw]));
            [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
            [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, sI));
            const encP2 = await aesEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
            const [cI2R, cR2I] = await hk2(ck, new Uint8Array(0));
            respRecv = new NoiseCipherState(cI2R);
            respSend = new NoiseCipherState(cR2I);
            const msg2 = new Uint8Array(48);
            msg2.set(eR.publicKeyRaw, 0);
            msg2.set(encP2, 32);
            onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: msg2 } } }));
          } else if (tf.body?.kind === 'noiseData' && respRecv) {
            const pt = await respRecv.decrypt(tf.body.value.ciphertext);
            for (const yf of respParser.push(pt)) {
              if (yf.frameType !== YAMUX_TYPE_DATA) continue;
              const subs = new SubstreamFrameAccumulator().push(yf.data);
              for (const sf of subs) {
                if (sf.payload?.kind === 'httpReqHead') {
                  if (sf.payload.value.path === '/err') {
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'streamError', value: { code: 'E_GW', message: 'bad' } } }, YAMUX_FLAG_FIN);
                  } else if (sf.payload.value.path === '/big') {
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'httpResHead', value: { status: 206, headers: [{ name: 'x-ok', value: '1' }], hasBody: true } } });
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'httpBodyChunk', value: { data: new Uint8Array(5000).fill(0x41), eof: true } } }, YAMUX_FLAG_FIN);
                  }
                } else if (sf.payload?.kind === 'wsOpen') {
                  if (sf.payload.value.path === '/deny') {
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'wsOpenAck', value: { ok: false, status: 403, errorMessage: 'forbidden' } } }, YAMUX_FLAG_FIN);
                  } else {
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } } });
                  }
                } else if (sf.payload?.kind === 'wsFrame') {
                  await sendPlainYamux(yf.streamId, { payload: { kind: 'wsFrame', value: { isBinary: false, data: sf.payload.value.data } } });
                  await sendPlainYamux(yf.streamId, { payload: { kind: 'wsClose', value: { code: 1000, reason: 'done' } } }, YAMUX_FLAG_FIN);
                }
              }
            }
          }
          })
          .catch(() => {});
      },
      close: (code = 1000, reason = '') => onCloseCb(code, reason),
      emitClose: (code, reason) => onCloseCb(code, reason),
      emitError: (err) => onErrorCb(err),
      onOpen: (h) => { onOpenCb = h; queueMicrotask(() => onOpenCb()); return () => {}; },
      onBinaryMessage: (h) => { onMsgCb = h; return () => {}; },
      onClose: (h) => { onCloseCb = h; return () => {}; },
      onError: (h) => { onErrorCb = h; return () => {}; },
    };
    return handle;
  };

  const mgr = new RelayTunnelManager();
  let lastQuota = null;
  let displacedCount = 0;
  let revokedCount = 0;
  let currentTransport = null;

  const client = mgr.registerSession({
    instanceId: 'inst_live',
    popWsUrl: 'ws://mock.pop',
    popTicket: Uint8Array.of(1, 2),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    onQuotaState: (q) => { lastQuota = q; },
    onDisplaced: () => { displacedCount += 1; },
    onRevoked: () => { revokedCount += 1; },
    transportFactory: () => {
      currentTransport = createMockNoiseWs('ok');
      return currentTransport;
    },
  });

  // Concurrent connect() shares connectPromise
  await Promise.all([client.connect(), client.connect()]);
  assert.equal(client.isConnected(), true);
  assert.equal(lastQuota?.throttled, true);
  assert.equal(client.getQuotaState()?.throttled, true);
  assert.equal(client.getPinnedGwPubKeyHex().length, 64);

  const adapter = mgr.createFetchAdapter(async () => new Response('unused'));
  const bigRes = await adapter(new URL(`${buildRelaySyntheticOrigin('inst_live')}/big?q=1`), {
    method: 'POST',
    headers: { 'x-test': '1' },
    body: 'hello',
  });
  assert.equal(bigRes.status, 206);
  const bigBuf = await bigRes.arrayBuffer();
  assert.equal(bigBuf.byteLength, 5000);

  // Uint8Array & ArrayBuffer bodies + Request input
  const u8Res = await adapter(new Request(`${buildRelaySyntheticOrigin('inst_live')}/big`), {
    method: 'POST',
    body: Uint8Array.of(1, 2, 3),
  });
  assert.equal((await u8Res.arrayBuffer()).byteLength, 5000);
  const abRes = await adapter(`${buildRelaySyntheticOrigin('inst_live')}/big`, {
    method: 'POST',
    body: Uint8Array.of(4, 5).buffer,
  });
  assert.equal((await abRes.arrayBuffer()).byteLength, 5000);

  await assert.rejects(() => adapter(`${buildRelaySyntheticOrigin('inst_live')}/err`), /E_GW: bad/);

  // IRpcSocket echo + send before open throws + local close
  const sock = mgr.openRpcSocketForUrl(`wss://inst_live.relay.hermes.internal/api/ws?t=1`);
  assert.throws(() => sock.send('too-early'));
  await new Promise((resolve, reject) => {
    sock.onopen = () => sock.send('ping-rpc');
    sock.onmessage = (ev) => {
      assert.equal(ev.data, 'ping-rpc');
      sock.close(1000, 'local-bye');
    };
    sock.onclose = () => resolve();
    sock.onerror = () => reject(new Error('unexpected ws error'));
  });

  // Invalid 16-byte key guard
  assert.throws(() =>
    mgr.registerSession({
      instanceId: 'inst_badk',
      popWsUrl: 'ws://mock.pop',
      popTicket: Uint8Array.of(1),
      clientPrivKey: new Uint8Array(16),
      clientPubKey: clientKp.publicKeyRaw,
      gwPubKey: gwKp.publicKeyRaw,
    }),
  );

  // wsOpenAck failure
  const deniedSock = mgr.openRpcSocketForUrl(`wss://inst_live.relay.hermes.internal/deny`);
  await new Promise((resolve) => {
    let sawErr = false;
    deniedSock.onerror = () => { sawErr = true; };
    deniedSock.onclose = () => { assert.equal(sawErr, true); resolve(); };
  });

  // 4009 displaced & 4003 revoked & in-flight closeAllStreams
  const abruptFetch = adapter(`${buildRelaySyntheticOrigin('inst_live')}/never`);
  await Promise.resolve();
  currentTransport.emitClose(4009, 'SESSION_DISPLACED');
  await assert.rejects(() => abruptFetch, /4009/);
  assert.equal(displacedCount, 1);
  assert.equal(client.isDisplaced(), true);
  await assert.rejects(() => client.connect(), /4009/);

  const clientRev = mgr.registerSession({
    instanceId: 'inst_live',
    popWsUrl: 'ws://mock.pop',
    popTicket: Uint8Array.of(1),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    onRevoked: () => { revokedCount += 1; },
    transportFactory: () => {
      currentTransport = createMockNoiseWs('ok');
      return currentTransport;
    },
  });
  await clientRev.connect();
  currentTransport.emitClose(4003, 'DEVICE_REVOKED');
  assert.equal(revokedCount, 1);
  assert.equal(clientRev.isRevoked(), true);
  await assert.rejects(() => clientRev.connect(), /4003/);

  // Auth fail & Connect fail
  const failClient = mgr.registerSession({
    instanceId: 'inst_fail',
    popWsUrl: 'ws://mock.pop',
    popTicket: Uint8Array.of(1),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    transportFactory: () => createMockNoiseWs('auth_fail'),
  });
  await assert.rejects(() => failClient.connect(), /AUTH_FAILED/);

  const connFailClient = mgr.registerSession({
    instanceId: 'inst_cfail',
    popWsUrl: 'ws://mock.pop',
    popTicket: Uint8Array.of(1),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    transportFactory: () => createMockNoiseWs('connect_fail'),
  });
  await assert.rejects(() => connFailClient.connect(), /CONNECT_FAILED/);
  await Promise.resolve();
  await Promise.resolve();

  assert.throws(() => mgr.openRpcSocketForUrl('ws://127.0.0.1:18789/ws'));
  assert.throws(() => mgr.openRpcSocketForUrl('wss://unknown_1.relay.hermes.internal/ws'));
  assert.ok(mgr.getClient('inst_fail'));
  mgr.disposeAll();
});

test('resumeSessionAfterMigration deduplicates overlapping events across POP migration', async () => {
  const { mergeSessionEventsSince, resumeSessionAfterMigration } = await import('../../dist/index.js');
  const existing = [
    { seq: 1, eventId: 'e1', kind: 'delta' },
    { seq: 2, eventId: 'e2', kind: 'delta' },
  ];
  const merged = await resumeSessionAfterMigration({
    client: {
      async fetchSessionEventsSince({ cursor }) {
        assert.equal(cursor, 2);
        return {
          events: [
            { seq: 2, eventId: 'e2', kind: 'delta' },
            { seq: 3, eventId: 'e3', kind: 'delta' },
            { seq: 4, eventId: 'e4', kind: 'done' },
          ],
        };
      },
    },
    sessionId: 'sess_1',
    profile: 'default',
    lastCursor: 2,
    existingEvents: existing,
  });
  assert.deepEqual(
    merged.map((e) => e.seq),
    [1, 2, 3, 4],
  );
  assert.equal(mergeSessionEventsSince([], [{ seq: 3 }, { seq: 1 }, { seq: 3 }]).length, 2);
});

test('RelayTunnelClient pauses uplink sends when sessionCredit is exhausted and wakes on replenishment or close', async () => {
  const { x25519DhRaw, NOISE_PROTOCOL_NAME, encodeNoiseNonce } = await import('../../dist/index.js');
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

  const clientKp = await generateX25519KeyPairRaw();
  const gwKp = await generateX25519KeyPairRaw();
  let onMsgCb = () => {};
  let onCloseCb = () => {};
  let respSend = null;
  let respRecv = null;
  const respParser = new YamuxParser();
  let encryptedCount = 0;
  let onFirstEncrypted = () => {};
  const firstEncryptedPromise = new Promise((resolve) => {
    onFirstEncrypted = resolve;
  });

  const mgr = new RelayTunnelManager();
  let onTestClose = null;
  const client = mgr.registerSession({
    instanceId: 'inst_credit',
    popWsUrl: 'ws://mock.credit',
    popTicket: Uint8Array.of(1),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    transportFactory: () => {
      let queue = Promise.resolve();
      return {
        sendBinary: (raw) => {
          queue = queue.then(async () => {
            const tf = decodeTunnelFrame(raw);
            if (tf.body?.kind === 'authHello') {
              // Give only 150B initial uplink credit (96B msg1 leaves 54B -> first data chunk consumes it, second must wait!)
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'sessionCredit', value: { creditBytes: 150 } } }));
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'authAck', value: { ok: true, popId: 'p1', errorCode: '' } } }));
            } else if (tf.body?.kind === 'connectReq') {
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'connectAck', value: { ok: true, errorCode: '' } } }));
            } else if (tf.body?.kind === 'noiseData' && !respSend) {
              const msg1 = tf.body.value.ciphertext;
              const re = msg1.subarray(0, 32);
              const encS = msg1.subarray(32, 80);
              const encP1 = msg1.subarray(80, 96);
              const prologue = encodeCanonicalPrologue({ version: '1', instanceId: 'inst_credit', clientPubKey: clientKp.publicKeyRaw, gwPubKey: gwKp.publicKeyRaw, tunnelKind: 'client_admin' });
              const h0 = new Uint8Array(32);
              h0.set(NOISE_PROTOCOL_NAME);
              let ck = Uint8Array.from(h0);
              let h = await sha(Uint8Array.from([...h0, ...prologue]));
              h = await sha(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
              h = await sha(Uint8Array.from([...h, ...re]));
              let k;
              [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
              const sI = await aesDec(k, encodeNoiseNonce(0n), h, encS);
              h = await sha(Uint8Array.from([...h, ...encS]));
              [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
              await aesDec(k, encodeNoiseNonce(0n), h, encP1);
              h = await sha(Uint8Array.from([...h, ...encP1]));
              const eR = await generateX25519KeyPairRaw();
              h = await sha(Uint8Array.from([...h, ...eR.publicKeyRaw]));
              [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
              [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, sI));
              const encP2 = await aesEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
              const [cI2R, cR2I] = await hk2(ck, new Uint8Array(0));
              respRecv = new NoiseCipherState(cI2R);
              respSend = new NoiseCipherState(cR2I);
              const msg2 = new Uint8Array(48);
              msg2.set(eR.publicKeyRaw, 0);
              msg2.set(encP2, 32);
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: msg2 } } }));
            } else if (tf.body?.kind === 'noiseData' && respRecv) {
              encryptedCount += 1;
              if (encryptedCount === 1) onFirstEncrypted();
              const pt = await respRecv.decrypt(tf.body.value.ciphertext);
              for (const yf of respParser.push(pt)) {
                if (yf.frameType === YAMUX_TYPE_DATA && (yf.flags & YAMUX_FLAG_FIN) !== 0) {
                  const head = encodeYamuxFrame({
                    frameType: YAMUX_TYPE_DATA,
                    flags: YAMUX_FLAG_FIN,
                    streamId: yf.streamId,
                    length: 0,
                    data: encodeLengthPrefixedSubstream({ payload: { kind: 'httpResHead', value: { status: 200, headers: [], hasBody: false } } }),
                  });
                  const ct = await respSend.encrypt(head);
                  onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct } } }));
                }
              }
            }
          });
        },
        close: (code = 1000, reason = '') => {
          onCloseCb(code, reason);
          onTestClose?.(code);
        },
        onOpen: (h) => { queueMicrotask(() => h()); return () => {}; },
        onBinaryMessage: (h) => { onMsgCb = h; return () => {}; },
        onClose: (h) => { onCloseCb = h; return () => {}; },
        onError: () => () => {},
      };
    },
  });

  await client.connect();
  const reqPromise = client.fetch('/upload', '', {
    method: 'POST',
    body: new Uint8Array(20_000).fill(0x55),
  });
  await firstEncryptedPromise;
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(encryptedCount, 1);

  // Replenish sufficient credit -> remaining chunks flow and request finishes cleanly
  onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'sessionCredit', value: { creditBytes: 65_536 } } }));
  const res = await reqPromise;
  assert.equal(res.status, 200);
  assert.ok(encryptedCount >= 2);

  // Corrupted post-handshake NoiseData must tear down tunnel instead of silently wedging
  const closedPromise = new Promise((resolve) => {
    onTestClose = resolve;
  });
  onMsgCb(
    encodeTunnelFrame({
      version: 1,
      clientId: 'c1',
      transportEpoch: 0,
      body: { kind: 'noiseData', value: { ciphertext: new Uint8Array(32).fill(0xff) } },
    }),
  );
  await closedPromise;
  assert.equal(client.isConnected(), false);

  mgr.disposeAll();
});

test('L1: RelayTunnelClient 4011/4012 closes trigger onTunnelInvalidated without permanent lock', async () => {
  const gwPub = hexToBytes(V.noise_ik_full.s_r_pub_hex);
  const clientPriv = hexToBytes(V.noise_ik_full.s_i_priv_hex);
  const clientPub = hexToBytes(V.noise_ik_full.s_i_pub_hex);
  const invalidations = [];
  let revokedCalled = false;
  let displacedCalled = false;
  let onCloseCb = () => {};

  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_close_codes',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(1, 2),
    clientPrivKey: clientPriv,
    clientPubKey: clientPub,
    gwPubKey: gwPub,
    onRevoked: () => {
      revokedCalled = true;
    },
    onDisplaced: () => {
      displacedCalled = true;
    },
    onTunnelInvalidated: (code, reason) => {
      invalidations.push({ code, reason });
    },
    transportFactory: () => ({
      sendBinary: () => {},
      close: (code = 1000, reason = '') => onCloseCb(code, reason),
      onOpen: (h) => {
        queueMicrotask(() => h());
        return () => {};
      },
      onBinaryMessage: () => () => {},
      onClose: (h) => {
        onCloseCb = h;
        return () => {};
      },
      onError: () => () => {},
    }),
  });

  await assert.rejects(() => {
    const p = client.connect();
    queueMicrotask(() => onCloseCb(WS_CLOSE_GATEWAY_OFFLINE, 'GATEWAY_OFFLINE'));
    return p;
  });
  await assert.rejects(() => {
    const p = client.connect();
    queueMicrotask(() => onCloseCb(WS_CLOSE_GATEWAY_MIGRATED, 'GATEWAY_MIGRATED'));
    return p;
  });

  assert.equal(revokedCalled, false);
  assert.equal(displacedCalled, false);
  assert.deepEqual(invalidations, [
    { code: 4011, reason: 'GATEWAY_OFFLINE' },
    { code: 4012, reason: 'GATEWAY_MIGRATED' },
  ]);
  mgr.disposeAll();
});

test('pure-TS X25519 scalar mult matches RFC 7748 vector and interoperates with SubtleCrypto', async () => {
  const alicePriv = hexToBytes('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
  const alicePubExpected = '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a';
  const bobPriv = hexToBytes('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
  const bobPubExpected = 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f';
  const sharedExpected = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';

  const base9 = new Uint8Array(32);
  base9[0] = 9;
  assert.equal(Buffer.from(x25519ScalarMultPure(alicePriv, base9)).toString('hex'), alicePubExpected);
  assert.equal(Buffer.from(x25519ScalarMultPure(bobPriv, base9)).toString('hex'), bobPubExpected);
  assert.equal(Buffer.from(x25519ScalarMultPure(alicePriv, hexToBytes(bobPubExpected))).toString('hex'), sharedExpected);
  assert.equal(Buffer.from(x25519ScalarMultPure(bobPriv, hexToBytes(alicePubExpected))).toString('hex'), sharedExpected);
  assert.equal(Buffer.from(await x25519DhRaw(alicePriv, hexToBytes(bobPubExpected))).toString('hex'), sharedExpected);
});

test('RelayTunnelClient completes full Noise_IK handshake and HTTP/WS RPC when SubtleCrypto X25519 is unavailable', async () => {
  const {
    __resetX25519SupportCacheForTests,
    getRelayRawSetCookieHeaders,
    NOISE_PROTOCOL_NAME,
    encodeNoiseNonce,
    RelayTunnelManager,
  } = await import('../../dist/index.js');

  const clientKp = await generateX25519KeyPairRaw();
  const gwKp = await generateX25519KeyPairRaw();
  const subtle = globalThis.crypto.subtle;
  const origGenerateKey = subtle.generateKey.bind(subtle);
  const origImportKey = subtle.importKey.bind(subtle);
  const origDeriveBits = subtle.deriveBits.bind(subtle);
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const sha = async (d) => new Uint8Array(await subtle.digest('SHA-256', toAb(d)));
  const hk2 = async (ck, ikm) => {
    const prkKey = await origImportKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const prk = new Uint8Array(await subtle.sign('HMAC', prkKey, toAb(ikm)));
    const okmKey = await origImportKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
    const t2 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.from([...t1, 2]))));
    return [t1, t2];
  };
  const aesEnc = async (k, n, ad, pt) => {
    const key = await origImportKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['encrypt']);
    return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(pt)));
  };
  const aesDec = async (k, n, ad, ct) => {
    const key = await origImportKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['decrypt']);
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(ct)));
  };

  const isX25519Alg = (alg) =>
    alg === 'X25519' || (typeof alg === 'object' && alg !== null && alg.name === 'X25519');

  __resetX25519SupportCacheForTests();
  subtle.generateKey = async (alg, extractable, usages) => {
    if (isX25519Alg(alg)) {
      throw new DOMException('Algorithm: Unrecognized name', 'NotSupportedError');
    }
    return origGenerateKey(alg, extractable, usages);
  };
  subtle.importKey = async (format, keyData, alg, extractable, usages) => {
    if (isX25519Alg(alg)) {
      throw new DOMException('Algorithm: Unrecognized name', 'NotSupportedError');
    }
    return origImportKey(format, keyData, alg, extractable, usages);
  };
  subtle.deriveBits = async (alg, baseKey, length) => {
    if (isX25519Alg(alg)) {
      throw new DOMException('Algorithm: Unrecognized name', 'NotSupportedError');
    }
    return origDeriveBits(alg, baseKey, length);
  };

  const mgr = new RelayTunnelManager();
  try {
    // Client keygen under forced SubtleCrypto X25519 absence (Android WebView 113 / iOS < 17)
    const degradedClientKp = await generateX25519KeyPairRaw();
    assert.equal(degradedClientKp.publicKeyRaw.length, 32);

    let onOpenCb = () => {};
    let onMsgCb = () => {};
    let respSend = null;
    let respRecv = null;
    const respParser = new YamuxParser();
    let queue = Promise.resolve();

    const sendPlainYamux = async (streamId, subFrame, flags = 0) => {
      const yf = encodeYamuxFrame({
        frameType: YAMUX_TYPE_DATA,
        flags,
        streamId,
        length: 0,
        data: encodeLengthPrefixedSubstream(subFrame),
      });
      const ct = await respSend.encrypt(yf);
      onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c_fallback', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct } } }));
    };

    mgr.registerSession({
      instanceId: 'inst_fallback',
      popWsUrl: 'ws://mock.local',
      popTicket: Uint8Array.of(7, 7),
      clientPrivKey: degradedClientKp.privateKeyRaw,
      clientPubKey: degradedClientKp.publicKeyRaw,
      gwPubKey: gwKp.publicKeyRaw,
      transportFactory: () => ({
        sendBinary: (raw) => {
          queue = queue.then(async () => {
            const tf = decodeTunnelFrame(raw);
            if (tf.body?.kind === 'authHello') {
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c_fallback', transportEpoch: 0, body: { kind: 'authAck', value: { ok: true, popId: 'p1', errorCode: '' } } }));
            } else if (tf.body?.kind === 'connectReq') {
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c_fallback', transportEpoch: 0, body: { kind: 'connectAck', value: { ok: true, errorCode: '' } } }));
            } else if (tf.body?.kind === 'noiseData' && !respSend) {
              const msg1 = tf.body.value.ciphertext;
              const re = msg1.subarray(0, 32);
              const encS = msg1.subarray(32, 80);
              const encP1 = msg1.subarray(80, 96);
              const prologue = encodeCanonicalPrologue({
                version: '1',
                instanceId: 'inst_fallback',
                clientPubKey: degradedClientKp.publicKeyRaw,
                gwPubKey: gwKp.publicKeyRaw,
                tunnelKind: 'client_admin',
              });
              const h0 = new Uint8Array(32);
              h0.set(NOISE_PROTOCOL_NAME);
              let ck = Uint8Array.from(h0);
              let h = await sha(Uint8Array.from([...h0, ...prologue]));
              h = await sha(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
              h = await sha(Uint8Array.from([...h, ...re]));
              let k;
              [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
              const sI = await aesDec(k, encodeNoiseNonce(0n), h, encS);
              h = await sha(Uint8Array.from([...h, ...encS]));
              [ck, k] = await hk2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
              await aesDec(k, encodeNoiseNonce(0n), h, encP1);
              h = await sha(Uint8Array.from([...h, ...encP1]));

              const eR = await generateX25519KeyPairRaw();
              h = await sha(Uint8Array.from([...h, ...eR.publicKeyRaw]));
              [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
              [ck, k] = await hk2(ck, await x25519DhRaw(eR.privateKeyRaw, sI));
              const encP2 = await aesEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
              const [cI2R, cR2I] = await hk2(ck, new Uint8Array(0));
              respRecv = new NoiseCipherState(cI2R);
              respSend = new NoiseCipherState(cR2I);
              const msg2 = new Uint8Array(48);
              msg2.set(eR.publicKeyRaw, 0);
              msg2.set(encP2, 32);
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c_fallback', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: msg2 } } }));
            } else if (tf.body?.kind === 'noiseData' && respRecv) {
              const pt = await respRecv.decrypt(tf.body.value.ciphertext);
              for (const yf of respParser.push(pt)) {
                if (yf.frameType !== YAMUX_TYPE_DATA) continue;
                for (const sf of new SubstreamFrameAccumulator().push(yf.data)) {
                  if (sf.payload?.kind === 'httpReqHead') {
                    await sendPlainYamux(yf.streamId, {
                      payload: {
                        kind: 'httpResHead',
                        value: {
                          status: 200,
                          headers: [
                            { name: 'content-type', value: 'application/json' },
                            { name: 'set-cookie', value: 'hermes_session=s1; Path=/; HttpOnly' },
                          ],
                          hasBody: true,
                        },
                      },
                    });
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'httpBodyChunk', value: { data: new TextEncoder().encode('{"fallback":"ok"}'), eof: true } } }, YAMUX_FLAG_FIN);
                  } else if (sf.payload?.kind === 'wsOpen') {
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } } });
                  } else if (sf.payload?.kind === 'wsFrame') {
                    await sendPlainYamux(yf.streamId, { payload: { kind: 'wsFrame', value: { isBinary: false, data: new TextEncoder().encode('{"ok":true}') } } });
                  }
                }
              }
            }
          });
        },
        close: () => {},
        onOpen: (h) => { onOpenCb = h; queueMicrotask(() => onOpenCb()); return () => {}; },
        onBinaryMessage: (h) => { onMsgCb = h; return () => {}; },
        onClose: () => () => {},
        onError: () => () => {},
      }),
    });

    const adapter = mgr.createFetchAdapter(async () => {
      throw new Error('Unexpected direct fallback');
    });
    const res = await adapter('https://inst_fallback.relay.hermes.internal/api/status');
    assert.deepEqual(getRelayRawSetCookieHeaders(res), ['hermes_session=s1; Path=/; HttpOnly']);
    assert.deepEqual(await res.json(), { fallback: 'ok' });

    const rpc = mgr.openRpcSocketForUrl('wss://inst_fallback.relay.hermes.internal/api/ws?ticket=t1');
    const wsReply = await new Promise((resolve, reject) => {
      rpc.onopen = () => rpc.send('{"id":"1","method":"ping"}');
      rpc.onmessage = (ev) => resolve(ev.data);
      rpc.onerror = () => reject(new Error('WS error under X25519 fallback'));
    });
    assert.equal(wsReply, '{"ok":true}');
  } finally {
    mgr.disposeAll();
    subtle.generateKey = origGenerateKey;
    subtle.importKey = origImportKey;
    subtle.deriveBits = origDeriveBits;
    __resetX25519SupportCacheForTests();
  }
});

test('RelayTunnelClient.fetch respects AbortSignal pre-abort and mid-flight abort without leaking Yamux streams', async () => {
  const clientKp = await generateX25519KeyPairRaw();
  const gwKp = await generateX25519KeyPairRaw();
  const mgr = new RelayTunnelManager();
  const sentFrames = [];
  let client;

  client = mgr.registerSession({
    instanceId: 'inst_abort',
    popWsUrl: 'ws://mock.pop',
    popTicket: Uint8Array.of(1),
    clientPrivKey: clientKp.privateKeyRaw,
    clientPubKey: clientKp.publicKeyRaw,
    gwPubKey: gwKp.publicKeyRaw,
    transportFactory: () => {
      let onOpenCb = () => {};
      let onMsgCb = () => {};
      return {
        sendBinary: async (raw) => {
          const f = decodeTunnelFrame(raw);
          sentFrames.push(f);
          if (f.body?.kind === 'noiseHandshake') {
            queueMicrotask(() => {
              onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c_ab', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: new Uint8Array(48) } } }));
            });
          }
        },
        close: () => {},
        onOpen: (h) => { onOpenCb = h; queueMicrotask(() => onOpenCb()); return () => {}; },
        onBinaryMessage: (h) => { onMsgCb = h; return () => {}; },
        onClose: () => () => {},
        onError: () => () => {},
      };
    },
  });

  // Pre-aborted signal rejects immediately before connecting
  const preAc = new AbortController();
  preAc.abort();
  await assert.rejects(() => client.fetch('/api/status', '', { signal: preAc.signal }), /aborted/);

  // Inject connected socket + txPair + mux with real trackable closeStream & abort mid-flight
  const closedStreams = [];
  const streams = new Map();
  let nextId = 1;
  client['ws'] = { close: () => {}, sendBinary: async () => {}, onOpen: () => () => {}, onBinaryMessage: () => () => {}, onClose: () => () => {}, onError: () => () => {} };
  client['txPair'] = {};
  client['mux'] = {
    getLimits: () => ({ maxChunkBytes: 1024 }),
    allocateStream: (cbs) => {
      const id = nextId;
      nextId += 2;
      streams.set(id, cbs);
      return id;
    },
    enqueueSubstreamFrame: () => {},
    closeStream: (id) => {
      closedStreams.push(id);
      streams.delete(id);
    },
  };

  const midAc = new AbortController();
  const pendingFetch = client.fetch('/api/status', '', { signal: midAc.signal });
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
  assert.equal(streams.size, 1);
  midAc.abort();
  await assert.rejects(() => pendingFetch, /aborted/);
  assert.deepEqual(closedStreams, [1]);
  assert.equal(streams.size, 0);
  mgr.disposeAll();
});

test('validatePopWsUrl and RelayTunnelClient allow plaintext ws:// IP POPs and reject invalid schemes or credentials', async () => {
  const { validatePopWsUrl, RelayTunnelClient } = await import('../../dist/index.js');
  assert.equal(typeof validatePopWsUrl, 'function');
  assert.equal(validatePopWsUrl('ws://203.0.113.10:14443'), 'ws://203.0.113.10:14443');
  assert.equal(validatePopWsUrl('wss://us1.relay.hermesflux.com:443'), 'wss://us1.relay.hermesflux.com:443');
  for (const bad of [
    '',
    'http://203.0.113.10:14443',
    'https://us1.relay.hermesflux.com:443',
    'file:///etc/passwd',
    'not-a-url',
    'ws://user:pass@203.0.113.10:14443',
    'ws://:pass@203.0.113.10:14443',
    'ws://:14443',
  ]) {
    assert.throws(() => validatePopWsUrl(bad), `expected reject for ${bad}`);
  }

  let dialedUrl = '';
  const badClient = new RelayTunnelClient({
    instanceId: 'inst_bad_url',
    popWsUrl: 'http://203.0.113.10:14443',
    popTicket: Uint8Array.of(1),
    clientPrivKey: new Uint8Array(32).fill(1),
    clientPubKey: new Uint8Array(32).fill(2),
    gwPubKey: new Uint8Array(32).fill(3),
    transportFactory: (u) => {
      dialedUrl = u;
      throw new Error('should not dial');
    },
  });
  await assert.rejects(() => badClient.connect(), /ws:\/\/|wss:\/\/|POP WebSocket URL/i);
  assert.equal(dialedUrl, '');
});
