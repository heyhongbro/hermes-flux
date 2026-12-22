import assert from 'node:assert/strict';
import test from 'node:test';

import {
  arbitrateRoute,
  ByteQueue,
  decodeSubstreamFrame,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeNoiseNonce,
  encodeTunnelFrame,
  encodeYamuxFrame,
  generateX25519KeyPairRaw,
  HermesGatewayClient,
  NOISE_PROTOCOL_NAME,
  NoiseCipherState,
  PrioritizedYamuxMux,
  probeRouteQuality,
  RelayTunnelManager,
  resolvePreviewAsset,
  resolveWorkspaceDirectory,
  RPC_SOCKET_READY_STATE,
  SubstreamFrameAccumulator,
  x25519DhRaw,
  YAMUX_FLAG_ACK,
  YAMUX_FLAG_FIN,
  YAMUX_FLAG_RST,
  YAMUX_FLAG_SYN,
  YAMUX_TYPE_DATA,
  YAMUX_TYPE_PING,
  YamuxParser,
} from '../../dist/index.js';

function createMockNoisePeer({
  instanceId,
  gwKp,
  onSubstreamFrame,
  onRawClientFrame,
  onYamuxFrame,
  onTransportInit,
  asyncClose = false,
}) {
  const subtle = globalThis.crypto.subtle;
  const toAb = (u8) => Uint8Array.from(u8).buffer;
  const sha = async (d) => new Uint8Array(await subtle.digest('SHA-256', toAb(d)));
  const hk2 = async (ck, ikm) => {
    const k1 = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const prk = new Uint8Array(await subtle.sign('HMAC', k1, toAb(ikm)));
    const k2 = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const t1 = new Uint8Array(await subtle.sign('HMAC', k2, toAb(Uint8Array.of(1))));
    const t2 = new Uint8Array(await subtle.sign('HMAC', k2, toAb(Uint8Array.from([...t1, 2]))));
    return [t1, t2];
  };
  const aesEnc = async (k, n, ad, pt) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['encrypt']);
    return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad) }, key, toAb(pt)));
  };
  const aesDec = async (k, n, ad, ct) => {
    const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['decrypt']);
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad) }, key, toAb(ct)));
  };

  return () => {
    let onOpen = () => {};
    let onMsg = () => {};
    let onClose = () => {};
    let respSendKey = null;
    let respRecvKey = null;
    let sendNonce = 0n;
    let recvNonce = 0n;
    let clientPubKey = null;
    const parser = new YamuxParser();
    let queue = Promise.resolve();

    const sendRawNoise = async (plainBytes) => {
      const ct = await aesEnc(respSendKey, encodeNoiseNonce(sendNonce++), new Uint8Array(0), plainBytes);
      onMsg(
        encodeTunnelFrame({
          version: 1,
          clientId: 'c1',
          transportEpoch: 0,
          body: { kind: 'noiseData', value: { ciphertext: ct } },
        }),
      );
      return ct.length;
    };

    const sendYamuxFrame = async (yf) => sendRawNoise(encodeYamuxFrame(yf));

    const sendSubstream = async (streamId, subFrame, flags = 0) =>
      sendYamuxFrame({
        frameType: YAMUX_TYPE_DATA,
        flags,
        streamId,
        length: 0,
        data: encodeLengthPrefixedSubstream(subFrame),
      });

    const transport = {
      onOpen(cb) {
        onOpen = cb;
        queueMicrotask(() => onOpen());
        return () => {};
      },
      onBinaryMessage(cb) {
        onMsg = cb;
        return () => {};
      },
      onClose(cb) {
        onClose = cb;
        return () => {};
      },
      onError() {
        return () => {};
      },
      sendBinary(raw) {
        queue = queue.then(async () => {
          const tf = decodeTunnelFrame(raw);
          await onRawClientFrame?.(tf);
          if (tf.body?.kind === 'authHello') {
            onMsg(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'authAck', value: { ok: true, popId: 'pop-1', errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'connectReq') {
            clientPubKey = tf.body.value.clientPubKey;
          } else if (tf.body?.kind === 'noiseData' && !respSendKey) {
            const msg1 = tf.body.value.ciphertext;
            const prologue = encodeCanonicalPrologue({
              version: '1',
              instanceId,
              clientPubKey,
              gwPubKey: gwKp.publicKeyRaw,
              tunnelKind: 'client_admin',
            });
            const h0 = new Uint8Array(32);
            h0.set(NOISE_PROTOCOL_NAME);
            let ck = Uint8Array.from(h0);
            let h = await sha(Uint8Array.from([...h0, ...prologue]));
            h = await sha(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));

            const re = msg1.subarray(0, 32);
            const encS = msg1.subarray(32, 80);
            const encP1 = msg1.subarray(80, 96);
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
            respRecvKey = cI2R;
            respSendKey = cR2I;

            const msg2 = Uint8Array.from([...eR.publicKeyRaw, ...encP2]);
            onMsg(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'noiseData', value: { ciphertext: msg2 } },
              }),
            );
          } else if (tf.body?.kind === 'noiseData' && respRecvKey) {
            const pt = await aesDec(
              respRecvKey,
              encodeNoiseNonce(recvNonce++),
              new Uint8Array(0),
              tf.body.value.ciphertext,
            );
            for (const yf of parser.push(pt)) {
              await onYamuxFrame?.(yf, { sendYamuxFrame, sendSubstream, sendRawNoise });
              if (yf.frameType === YAMUX_TYPE_DATA && yf.data.length >= 4) {
                const len = new DataView(yf.data.buffer, yf.data.byteOffset, 4).getUint32(0, false);
                if (4 + len <= yf.data.length) {
                  const sf = decodeSubstreamFrame(yf.data.subarray(4, 4 + len));
                  await onSubstreamFrame?.({ streamId: yf.streamId, sf, sendSubstream, sendYamuxFrame, sendRawNoise });
                }
              }
            }
          }
        });
      },
      close(code = 1000, reason = '') {
        if (!asyncClose) {
          onClose(code, reason);
        }
        // When asyncClose=true (simulating WebView async ws.close), do NOT fire onClose synchronously.
      },
      emitRaw(frame) {
        onMsg(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, ...frame }));
      },
      emitClose(code = 1006, reason = 'drop') {
        onClose(code, reason);
      },
      sendRawNoise,
      sendYamuxFrame,
      sendSubstream,
    };
    onTransportInit?.(transport);
    return transport;
  };
}

test('RG-2b: AbortController.abort() and reader.cancel() emit YAMUX_FLAG_RST; trailing DATA on aborted stream is silently discarded; closeStream() does not emit RST', async () => {
  const sentFrames = [];
  const parser = new YamuxParser();
  const mux = new PrioritizedYamuxMux(async (plain) => {
    for (const yf of parser.push(plain)) {
      sentFrames.push(yf);
    }
  });

  // 1. Clean closeStream() must NOT emit YAMUX_FLAG_RST
  const cleanId = mux.allocateStream({ onFrame: () => {}, onClose: () => {} });
  mux.closeStream(cleanId);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    sentFrames.some((f) => f.streamId === cleanId && (f.flags & YAMUX_FLAG_RST) !== 0),
    false,
    'clean closeStream() must not emit RST',
  );

  // 2. abortStream() must emit high-priority YAMUX_FLAG_RST
  const abortId = mux.allocateStream({ onFrame: () => {}, onClose: () => {} });
  assert.equal(typeof mux.abortStream, 'function', 'PrioritizedYamuxMux must expose abortStream()');
  mux.abortStream(abortId);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    sentFrames.some((f) => f.streamId === abortId && (f.flags & YAMUX_FLAG_RST) !== 0),
    true,
    'abortStream() must emit YAMUX_FLAG_RST',
  );

  // 3. Trailing DATA for already-aborted stream must be silently discarded (N-1 Old Sidecar safety)
  assert.doesNotThrow(() => {
    mux.handleInboundYamuxFrame({
      frameType: YAMUX_TYPE_DATA,
      flags: 0,
      streamId: abortId,
      length: 4,
      data: new Uint8Array([1, 2, 3, 4]),
    });
  });

  // 4. End-to-end RelayTunnelClient: AbortController.abort() and reader.cancel() both emit YAMUX_FLAG_RST
  const kpClient = await generateX25519KeyPairRaw();
  const kpGw = await generateX25519KeyPairRaw();
  const rstStreamIds = [];
  const rstWaiters = [];
  const waitForRst = (predicate) =>
    new Promise((resolve, reject) => {
      if (rstStreamIds.some(predicate)) {
        resolve();
        return;
      }
      const timer = setTimeout(() => reject(new Error('Timed out waiting for YAMUX_FLAG_RST')), 3000);
      rstWaiters.push({ predicate, resolve: () => { clearTimeout(timer); resolve(); } });
    });
  let peerRef = null;
  let cancelStreamId = -1;
  let resolveSlowHeadSeen = () => {};
  const slowHeadSeen = new Promise((r) => { resolveSlowHeadSeen = r; });

  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_rg2b',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createMockNoisePeer({
      instanceId: 'inst_rg2b',
      gwKp: kpGw,
      onTransportInit: (t) => {
        peerRef = t;
      },
      onYamuxFrame: async (yf) => {
        if ((yf.flags & YAMUX_FLAG_RST) !== 0) {
          rstStreamIds.push(yf.streamId);
          for (let i = rstWaiters.length - 1; i >= 0; i -= 1) {
            if (rstWaiters[i].predicate(yf.streamId)) {
              const w = rstWaiters.splice(i, 1)[0];
              w.resolve();
            }
          }
        }
      },
      onSubstreamFrame: async ({ streamId, sf, sendSubstream }) => {
        if (sf.payload?.kind === 'httpReqHead' && sf.payload.value.path === '/slow-head') {
          resolveSlowHeadSeen();
        } else if (sf.payload?.kind === 'httpReqHead' && sf.payload.value.path === '/stream-cancel') {
          cancelStreamId = streamId;
          await sendSubstream(streamId, {
            payload: { kind: 'httpResHead', value: { status: 200, headers: [], hasBody: true } },
          });
        }
      },
    }),
  });

  await client.connect();

  // Abort while awaiting headers (wait until peer sees /slow-head so stream is allocated on wire)
  const ac = new AbortController();
  const abortRstP = waitForRst(() => true);
  const abortPromise = client.fetch('/slow-head', '', { signal: ac.signal });
  await slowHeadSeen;
  ac.abort();
  await assert.rejects(() => abortPromise, /aborted/i);
  await abortRstP;
  assert.equal(rstStreamIds.length, 1, 'AbortController.abort() must emit YAMUX_FLAG_RST');

  // Cancel ReadableStream body mid-download
  const res = await client.fetch('/stream-cancel', '');
  const cancelRstP = waitForRst((id) => id === cancelStreamId);
  const reader = res.body.getReader();
  await reader.cancel('user-cancelled');
  await cancelRstP;
  assert.equal(rstStreamIds.includes(cancelStreamId), true, 'reader.cancel() must emit YAMUX_FLAG_RST');

  // Trailing DATA from Old Sidecar after cancel must not crash or tear down tunnel
  await peerRef.sendSubstream(cancelStreamId, {
    payload: { kind: 'httpBodyChunk', value: { data: new Uint8Array([9, 9, 9]), eof: false } },
  });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(client.isConnected(), true, 'trailing DATA on aborted stream must be silently discarded');

  mgr.disposeAll();
});

test('RG-7: NoiseCipherState CryptoKey cache (<=2 importKey for 2000x16KiB), O(N) YamuxParser & SubstreamFrameAccumulator (<400ms), post-decrypt credit & tail-flush', async (t) => {
  // 1. 2000 x 16 KiB encrypt/decrypt with subtle.importKey spy
  const origImportKey = globalThis.crypto.subtle.importKey.bind(globalThis.crypto.subtle);
  let importKeyCalls = 0;
  globalThis.crypto.subtle.importKey = async (...args) => {
    importKeyCalls += 1;
    return origImportKey(...args);
  };

  try {
    const key = new Uint8Array(32).fill(0x42);
    const enc = new NoiseCipherState(key);
    const dec = new NoiseCipherState(key);
    const chunk = new Uint8Array(16_384).fill(0x5a);

    const t0 = performance.now();
    for (let i = 0; i < 2000; i += 1) {
      const ct = await enc.encrypt(chunk);
      const pt = await dec.decrypt(ct);
      if (i === 0 || i === 1999) {
        assert.equal(pt.length, 16_384);
        assert.equal(pt[0], 0x5a);
      }
    }
    const elapsedCryptoMs = performance.now() - t0;
    assert.ok(
      importKeyCalls <= 2,
      `NoiseCipherState must cache CryptoKey (expected <= 2 importKey calls, got ${importKeyCalls})`,
    );

    // Rekey must invalidate cached CryptoKey and continue working
    await enc.rekey();
    await dec.rekey();
    const afterRekeyCt = await enc.encrypt(Uint8Array.of(1, 2, 3));
    const afterRekeyPt = await dec.decrypt(afterRekeyCt);
    assert.deepEqual(afterRekeyPt, Uint8Array.of(1, 2, 3));
    assert.ok(elapsedCryptoMs >= 0);
  } finally {
    globalThis.crypto.subtle.importKey = origImportKey;
  }

  // 2. O(N) YamuxParser + SubstreamFrameAccumulator performance on 2000 x 16 KiB frames (<400ms)
  const parser = new YamuxParser();
  const acc = new SubstreamFrameAccumulator();
  const bodyPayload = new Uint8Array(16_384).fill(0x33);
  const subBytes = encodeLengthPrefixedSubstream({
    payload: { kind: 'httpBodyChunk', value: { data: bodyPayload, eof: false } },
  });
  const yamuxWire = encodeYamuxFrame({
    frameType: YAMUX_TYPE_DATA,
    flags: 0,
    streamId: 1,
    length: subBytes.length,
    data: subBytes,
  });

  // Push all 2000 frames in small slices to stress buffer accumulation
  const tParse = performance.now();
  let parsedYamux = 0;
  let parsedSub = 0;
  for (let i = 0; i < 2000; i += 1) {
    const mid = 7;
    const f1 = parser.push(yamuxWire.subarray(0, mid));
    const f2 = parser.push(yamuxWire.subarray(mid));
    for (const yf of [...f1, ...f2]) {
      parsedYamux += 1;
      const sfs = acc.push(yf.data);
      parsedSub += sfs.length;
    }
  }
  const parseElapsedMs = performance.now() - tParse;
  assert.equal(parsedYamux, 2000);
  assert.equal(parsedSub, 2000);
  assert.ok(parseElapsedMs < 400, `YamuxParser + SubstreamFrameAccumulator must be O(N) < 400ms, got ${parseElapsedMs.toFixed(1)}ms`);

  // 3. Post-decrypt sessionCredit + tail-flush timer (25-50ms) + YAMUX_TYPE_PING RTT
  const kpClient = await generateX25519KeyPairRaw();
  const kpGw = await generateX25519KeyPairRaw();
  const creditEvents = [];
  let resolveNextCredit = null;
  let peer = null;
  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_rg7_credit',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createMockNoisePeer({
      instanceId: 'inst_rg7_credit',
      gwKp: kpGw,
      onTransportInit: (t) => {
        peer = t;
      },
      onRawClientFrame: (tf) => {
        if (tf.body?.kind === 'sessionCredit') {
          creditEvents.push({ bytes: tf.body.value.creditBytes, at: Date.now() });
          if (resolveNextCredit) {
            const fn = resolveNextCredit;
            resolveNextCredit = null;
            fn();
          }
        }
      },
      onYamuxFrame: async (yf, helpers) => {
        if (yf.frameType === YAMUX_TYPE_PING && (yf.flags & YAMUX_FLAG_SYN) !== 0) {
          await helpers.sendYamuxFrame({
            frameType: YAMUX_TYPE_PING,
            flags: YAMUX_FLAG_ACK,
            streamId: 0,
            length: yf.length,
            data: new Uint8Array(0),
          });
        }
      },
    }),
  });

  await client.connect();

  // P1 YAMUX_TYPE_PING probe + deterministic tail-flush timer check (25-50ms)
  assert.equal(typeof client.ping, 'function', 'RelayTunnelClient must support ping()');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const creditsBeforeSmall = creditEvents.length;
    const creditFlushedLatch = new Promise((resolve) => {
      resolveNextCredit = resolve;
    });
    const sentCtLen = await peer.sendYamuxFrame({
      frameType: YAMUX_TYPE_DATA,
      flags: 0,
      streamId: 99,
      length: 128,
      data: new Uint8Array(128),
    });
    // Send a ping after the small frame: recvChain is FIFO, so once ping() resolves,
    // the small frame has been decrypted and the tail-flush timer is guaranteed scheduled.
    const rttMs = await client.ping(2000);
    assert.ok(typeof rttMs === 'number' && rttMs >= 0 && rttMs < 2000, `Expected valid RTT, got ${rttMs}`);
    assert.equal(creditEvents.length, creditsBeforeSmall, 'Small frame below threshold must not flush before tail timer');
    t.mock.timers.tick(50);
    await creditFlushedLatch;
    const flushedCredits = creditEvents.slice(creditsBeforeSmall);
    const totalFlushed = flushedCredits.reduce((sum, e) => sum + e.bytes, 0);
    assert.ok(
      totalFlushed >= sentCtLen,
      `Small trailing frame (${sentCtLen}B) must flush sessionCredit via tail-flush timer (got ${totalFlushed}B)`,
    );
  } finally {
    t.mock.timers.reset();
  }

  // Tampered ciphertext (decrypt failure) must NOT emit sessionCredit before/after failure
  const creditsBeforeBad = creditEvents.length;
  peer.emitRaw({
    body: { kind: 'noiseData', value: { ciphertext: new Uint8Array(20_000).fill(0xff) } },
  });
  // Wait for client tunnel to abort via microtasks + single 10ms tick
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(client.isConnected(), false, 'Tampered ciphertext must abort tunnel');
  assert.equal(
    creditEvents.length,
    creditsBeforeBad,
    'sessionCredit must NOT be emitted when decrypt() fails (must run post-decrypt)',
  );

  mgr.disposeAll();
});

test('RG-10: async WebView ws.close() dispose() rejects in-flight fetch() & openRpcSocket() in <50ms; yamux FIN+non-empty DATA invokes onClose()', async () => {
  // 1. Yamux FIN + non-empty DATA invokes BOTH onFrame AND onClose
  let frameDelivered = false;
  let closedCalled = false;
  const mux = new PrioritizedYamuxMux(async () => {});
  const sid = mux.allocateStream({
    onFrame: () => {
      frameDelivered = true;
    },
    onClose: () => {
      closedCalled = true;
    },
  });
  const subHead = encodeLengthPrefixedSubstream({
    payload: { kind: 'httpResHead', value: { status: 204, headers: [], hasBody: false } },
  });
  mux.handleInboundYamuxFrame({
    frameType: YAMUX_TYPE_DATA,
    flags: YAMUX_FLAG_FIN,
    streamId: sid,
    length: subHead.length,
    data: subHead,
  });
  assert.equal(frameDelivered, true, 'non-empty DATA+FIN must deliver substream frame');
  assert.equal(closedCalled, true, 'non-empty DATA+FIN must ALSO invoke onClose()');

  // 2. Async WebView ws.close() -> dispose() rejects in-flight fetch() & openRpcSocket() in <50ms
  const kpClient = await generateX25519KeyPairRaw();
  const kpGw = await generateX25519KeyPairRaw();
  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_rg10_dispose',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createMockNoisePeer({
      instanceId: 'inst_rg10_dispose',
      gwKp: kpGw,
      asyncClose: true,
      onSubstreamFrame: async () => {
        // Deliberately never respond so fetch & rpcSocket stay in-flight
      },
    }),
  });

  await client.connect();

  const inflightFetch = client.fetch('/never-responds', '');
  const rpcSock = client.openRpcSocket('/ws', '');
  let rpcClosed = false;
  const rpcClosedPromise = new Promise((resolve) => {
    rpcSock.onclose = () => {
      rpcClosed = true;
      resolve();
    };
  });
  await new Promise((r) => setTimeout(r, 15));

  const tDispose = performance.now();
  client.dispose();

  const fetchSettled = await inflightFetch.then(
    () => 'resolved',
    () => 'rejected',
  );
  await rpcClosedPromise;
  const disposeElapsed = performance.now() - tDispose;

  assert.equal(fetchSettled, 'rejected', 'dispose() must immediately reject in-flight fetch() even with async ws.close()');
  assert.equal(rpcClosed, true, 'dispose() must immediately close in-flight openRpcSocket()');
  assert.equal(rpcSock.readyState, RPC_SOCKET_READY_STATE.CLOSED);
  assert.ok(disposeElapsed < 50, `dispose() must settle pending streams in <50ms, got ${disposeElapsed.toFixed(1)}ms`);

  // 3. Reconnect with a fresh ticket resets YamuxParser so partial bytes from previous connection cannot corrupt next session
  let peerIdx = 0;
  let firstPeer = null;
  const resetTransportFactory = createMockNoisePeer({
    instanceId: 'inst_rg10_reset',
    gwKp: kpGw,
    onTransportInit: (t) => {
      peerIdx += 1;
      if (peerIdx === 1) firstPeer = t;
    },
    onSubstreamFrame: async ({ streamId, sf, sendSubstream }) => {
      if (sf.payload?.kind === 'httpReqHead') {
        await sendSubstream(
          streamId,
          { payload: { kind: 'httpResHead', value: { status: 204, headers: [], hasBody: false } } },
          YAMUX_FLAG_FIN,
        );
      }
    },
  });
  const client2 = mgr.registerSession({
    instanceId: 'inst_rg10_reset',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: resetTransportFactory,
  });
  await client2.connect();
  // Inject a partial 5-byte Yamux header into first session before dropping it
  await firstPeer.sendRawNoise(new Uint8Array([0, 0, 0, 0, 1]));
  await new Promise((r) => setTimeout(r, 15));
  firstPeer.emitClose(1006, 'network-drop');
  await assert.rejects(() => client2.connect(), /ticket spent/i);
  const client2Fresh = mgr.registerSession({
    instanceId: 'inst_rg10_reset',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(2),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: resetTransportFactory,
  });
  await client2Fresh.connect();
  const res2 = await client2Fresh.fetch('/after-reset', '');
  assert.equal(res2.status, 204);
  assert.equal(await res2.text(), '', '204 with DATA+FIN must complete res.text() cleanly');
  mgr.disposeAll();
});

test('Part B core: fileTreeService prioritizes /api/fs/list before /api/files; previewResourceResolver prefers /api/fs/download and restricts fallback on 401/403/413/timeout', async () => {
  // 1. fileTreeService prioritizes /api/fs/list before /api/files
  const treeCalls = [];
  const treeRes = await resolveWorkspaceDirectory('/work/repo', {
    gatewayUrl: 'https://inst_1.relay.hermes.internal',
    profile: 'coder',
    platformBridge: {
      httpProxy: async ({ path: ep }) => {
        treeCalls.push(ep);
        return {
          path: '/work/repo',
          entries: [{ name: 'index.ts', path: '/work/repo/index.ts', is_directory: false }],
        };
      },
    },
  });
  assert.ok('nodes' in treeRes);
  assert.match(treeCalls[0], /^\/api\/fs\/list\?/, 'fileTreeService must prioritize /api/fs/list before legacy /api/files');
  assert.equal(treeCalls.length, 1);

  // 2. previewResourceResolver prefers /api/fs/download and does NOT blindly fall back on 401/403/413/timeout
  for (const errMsg of ['HTTP 401: Unauthorized', 'HTTP 403: Forbidden', 'HTTP 413: too large', 'TimeoutError: The operation was aborted due to timeout']) {
    const calls = [];
    const res = await resolvePreviewAsset('/work/repo/photo.png', {
      gatewayUrl: 'https://inst_1.relay.hermes.internal',
      platformBridge: {
        httpProxy: async (opts) => {
          calls.push(opts.path);
          throw new Error(errMsg);
        },
      },
    });
    assert.equal(res.ok, false);
    assert.equal(calls.length, 1, `Must NOT blindly fall back on "${errMsg}" (got ${calls.join(', ')})`);
    assert.match(calls[0], /^\/api\/fs\/download\?/, 'Binary preview must try /api/fs/download first');
  }

  // Fallback IS allowed strictly on 404 / 405 / 501 / SPA-HTML
  const fbCalls = [];
  const fbRes = await resolvePreviewAsset('/work/repo/legacy.png', {
    gatewayUrl: 'https://inst_1.relay.hermes.internal',
    platformBridge: {
      httpProxy: async (opts) => {
        fbCalls.push(opts.path);
        if (opts.path.startsWith('/api/fs/download')) throw new Error('HTTP 404: Not Found');
        if (opts.path.startsWith('/api/fs/read-data-url')) return 'data:image/png;base64,QUJD';
        throw new Error('HTTP 404: Not Found');
      },
    },
  });
  assert.equal(fbRes.ok, true);
  assert.equal(fbCalls.length, 2);
});

test('Part B core: HermesGatewayClient heartbeat watchdog supports bounded activity deferral (up to 2 deferrals / max 30s)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  try {
    let closedCount = 0;
    let tunnelAlive = true;
    let pingCalls = 0;

    const client = new HermesGatewayClient({
      url: 'wss://inst_1.relay.hermes.internal/ws',
      enableHeartbeat: true,
      enableLifecycleWake: false,
      heartbeatIntervalMs: 10_000,
      heartbeatTimeoutMs: 5_000,
      checkTunnelActivity: async () => ({
        connected: tunnelAlive,
        pingOk: tunnelAlive,
      }),
      socketFactory: () => {
        const sock = {
          readyState: RPC_SOCKET_READY_STATE.CONNECTING,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(raw) {
            const msg = JSON.parse(raw);
            if (msg.method === 'ping') {
              pingCalls += 1;
              if (pingCalls === 1) {
                queueMicrotask(() => {
                  sock.onmessage?.({
                    data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }),
                  });
                });
              }
            }
          },
          close() {
            closedCount += 1;
            sock.readyState = RPC_SOCKET_READY_STATE.CLOSED;
            sock.onclose?.({ code: 1000, reason: 'watchdog' });
          },
        };
        queueMicrotask(() => {
          sock.readyState = RPC_SOCKET_READY_STATE.OPEN;
          sock.onopen?.({});
        });
        return sock;
      },
    });

    client.connect();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(client.getState(), 'CONNECTED');

    // 1st heartbeat cycle (t=10s ping sent, t=15s timeout -> deferral #1)
    t.mock.timers.tick(10_000);
    t.mock.timers.tick(5_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(closedCount, 0, '1st heartbeat timeout must be deferred when tunnel is alive');

    // 2nd heartbeat cycle (t=20s ping sent, t=25s timeout -> deferral #2)
    t.mock.timers.tick(5_000);
    t.mock.timers.tick(5_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(closedCount, 0, '2nd heartbeat timeout must be deferred when tunnel is alive');

    // 3rd heartbeat cycle (t=30s ping sent, t=35s timeout -> exceeds max 2 deferrals -> must tear down RPC WS)
    t.mock.timers.tick(5_000);
    t.mock.timers.tick(5_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(closedCount, 1, '3rd heartbeat timeout must exceed 2-deferral bound and close RPC WS');

    client.disconnect();
  } finally {
    t.mock.timers.reset();
  }
});

test('Part A & B core edge branches: ByteQueue, YamuxMux ping timeout/abort purge, routeArbitrator prepareCandidate, and watchdog rttMs/error', async (t) => {
  // 1. ByteQueue boundary branches (peek/read 0, partial cross-chunk read, >64 chunk compaction)
  const q = new ByteQueue();
  assert.equal(q.peek(0).length, 0);
  assert.equal(q.read(0).length, 0);
  q.skip(0);
  q.push(new Uint8Array(0));
  q.push(Uint8Array.of(1, 2));
  q.push(Uint8Array.of(3, 4, 5));
  assert.equal(q.length, 5);
  q.skip(1);
  assert.deepEqual(q.read(3), Uint8Array.of(2, 3, 4));
  q.skip(10);
  assert.equal(q.length, 0);
  for (let i = 0; i < 70; i += 1) q.push(Uint8Array.of(i & 0xff));
  q.skip(66);
  assert.equal(q.length, 4);
  assert.deepEqual(q.read(4), Uint8Array.of(66, 67, 68, 69));

  // 2. PrioritizedYamuxMux: abortStream purges queued low-priority chunks, ignores unknown stream, sendPing timeout & closeAllStreams reject
  const mux = new PrioritizedYamuxMux(async () => {
    await new Promise(() => {}); // hold drain so lowQueue items remain queued
  });
  mux.abortStream(9999); // non-existent stream no-op
  const sid1 = mux.allocateStream({ onFrame: () => {}, onClose: () => {} });
  const sid2 = mux.allocateStream({ onFrame: () => {}, onClose: () => {} });
  mux.enqueueSubstreamFrame(sid1, false, { payload: { kind: 'httpBodyChunk', value: { data: Uint8Array.of(1, 2), eof: false } } });
  mux.enqueueSubstreamFrame(sid2, false, { payload: { kind: 'httpBodyChunk', value: { data: Uint8Array.of(3, 4), eof: false } } });
  mux.abortStream(sid1);

  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
  let gwClient = null;
  let errClient = null;
  try {
    const pingTimeoutP = mux.sendPing(100);
    t.mock.timers.tick(120);
    await assert.rejects(() => pingTimeoutP, /Yamux ping timed out/);

    const pingClosedP = mux.sendPing(5000);
    mux.closeAllStreams('mux_shutdown');
    await assert.rejects(() => pingClosedP, /mux_shutdown/);

    // 3. probeRouteQuality & arbitrateRoute prepareCandidate edge branches
    const relayCand = { kind: 'relay', target: 'https://inst_x.relay.hermes.internal' };
    const preAborted = new AbortController();
    preAborted.abort();
    const resPre = await probeRouteQuality({
      candidate: relayCand,
      outerSignal: preAborted.signal,
      prepareCandidate: async () => ({ ok: true }),
      probe: async () => ({ ok: true, latencyMs: 5 }),
    });
    assert.equal(resPre.ok, false);

    // Mid-prepare outer abort
    const midAc = new AbortController();
    const resMidP = probeRouteQuality({
      candidate: relayCand,
      outerSignal: midAc.signal,
      prepareCandidate: () => new Promise(() => {}),
      probe: async () => ({ ok: true, latencyMs: 5 }),
    });
    midAc.abort();
    const resMid = await resMidP;
    assert.equal(resMid.ok, false);

    // Prepare timeout
    const resTimeoutP = probeRouteQuality({
      candidate: relayCand,
      prepareTimeoutMs: 500,
      prepareCandidate: () => new Promise(() => {}),
      probe: async () => ({ ok: true, latencyMs: 5 }),
    });
    t.mock.timers.tick(600);
    const resTimeout = await resTimeoutP;
    assert.equal(resTimeout.ok, false);
    assert.match(resTimeout.error || '', /timed out/i);

    // Prepare throws error
    const resThrow = await probeRouteQuality({
      candidate: relayCand,
      prepareCandidate: async () => {
        throw new Error('prep_boom');
      },
      probe: async () => ({ ok: true, latencyMs: 5 }),
    });
    assert.equal(resThrow.ok, false);
    assert.match(resThrow.error || '', /prep_boom/);

    // arbitrateRoute cached candidate prepareCandidate throws -> falls through to full arbitration
    let prepAttempt = 0;
    const arbRes = await arbitrateRoute({
      candidates: [
        { kind: 'relay', target: 'https://inst_cache.relay.hermes.internal' },
        { kind: 'lan', target: 'http://192.168.1.9:8787' },
      ],
      cachedTarget: 'https://inst_cache.relay.hermes.internal',
      prepareCandidate: async (c) => {
        prepAttempt += 1;
        if (c.kind === 'relay' && prepAttempt === 1) {
          throw new Error('cached_prep_fail');
        }
        return { ok: true };
      },
      probe: async (c) => ({ ok: c.kind === 'lan', latencyMs: 8 }),
      sampleCount: 1,
      warmup: false,
    });
    assert.equal(arbRes.winner.kind, 'lan');

    // 4. HermesGatewayClient checkTunnelActivity rttMs propagation + lastInboundActivityAt + error catch
    const latEvents = [];
    let checkMode = 'rtt';
    let closedCount = 0;
    let gwPings = 0;
    gwClient = new HermesGatewayClient({
      url: 'wss://inst_2.relay.hermes.internal/ws',
      enableHeartbeat: true,
      enableLifecycleWake: false,
      heartbeatIntervalMs: 10_000,
      heartbeatTimeoutMs: 5_000,
      onPingLatency: (ms) => latEvents.push(ms),
      checkTunnelActivity: async () => {
        if (checkMode === 'rtt') {
          return { connected: true, pingOk: true, rttMs: 19 };
        }
        if (checkMode === 'activity') {
          return { connected: true, pingOk: false, lastInboundActivityAt: Date.now() };
        }
        throw new Error('probe_error');
      },
      socketFactory: () => {
        const sock = {
          readyState: RPC_SOCKET_READY_STATE.CONNECTING,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(raw) {
            const msg = JSON.parse(raw);
            if (msg.method === 'ping') {
              gwPings += 1;
              if (gwPings === 1) {
                queueMicrotask(() => {
                  sock.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }) });
                });
              }
            }
          },
          close() {
            closedCount += 1;
            sock.readyState = RPC_SOCKET_READY_STATE.CLOSED;
            sock.onclose?.({ code: 1000, reason: 'watchdog' });
          },
        };
        queueMicrotask(() => {
          sock.readyState = RPC_SOCKET_READY_STATE.OPEN;
          sock.onopen?.({});
        });
        return sock;
      },
    });
    gwClient.connect();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    // Deferral #1 with rttMs -> reports latency 19
    t.mock.timers.tick(10_000);
    t.mock.timers.tick(5_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(closedCount, 0);
    assert.ok(latEvents.includes(19), `Expected onPingLatency to receive 19ms, got ${JSON.stringify(latEvents)}`);

    // Deferral #2 via recent lastInboundActivityAt
    checkMode = 'activity';
    t.mock.timers.tick(5_000);
    t.mock.timers.tick(5_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(closedCount, 0);

    // Now test checkTunnelActivity throwing on a fresh client
    gwClient.disconnect();
    let errClosed = 0;
    let errPings = 0;
    errClient = new HermesGatewayClient({
      url: 'wss://inst_3.relay.hermes.internal/ws',
      enableHeartbeat: true,
      enableLifecycleWake: false,
      heartbeatIntervalMs: 10_000,
      heartbeatTimeoutMs: 5_000,
      checkTunnelActivity: async () => {
        throw new Error('tunnel_probe_boom');
      },
      socketFactory: () => {
        const sock = {
          readyState: RPC_SOCKET_READY_STATE.CONNECTING,
          onopen: null,
          onmessage: null,
          onerror: null,
          onclose: null,
          send(raw) {
            const msg = JSON.parse(raw);
            if (msg.method === 'ping') {
              errPings += 1;
              if (errPings === 1) {
                queueMicrotask(() => {
                  sock.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { pong: true } }) });
                });
              }
            }
          },
          close() {
            errClosed += 1;
            sock.readyState = RPC_SOCKET_READY_STATE.CLOSED;
            sock.onclose?.({ code: 1000, reason: 'watchdog' });
          },
        };
        queueMicrotask(() => {
          sock.readyState = RPC_SOCKET_READY_STATE.OPEN;
          sock.onopen?.({});
        });
        return sock;
      },
    });
    errClient.connect();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(10_000);
    t.mock.timers.tick(5_000);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(errClosed, 1, 'checkTunnelActivity throw must fall through to watchdog teardown');
  } finally {
    gwClient?.disconnect();
    errClient?.disconnect();
    t.mock.timers.reset();
  }
});

test('ROUTE_PROBE_DEFAULTS lowers prepareTimeoutMs to 3500ms and arbitrateRoute finishes within fastWinnerGraceMs without losing symmetric fairness', async (t) => {
  const { ROUTE_PROBE_DEFAULTS } = await import('../../dist/relay/routeArbitrator.js');
  assert.equal(ROUTE_PROBE_DEFAULTS.prepareTimeoutMs, 3_500);
  assert.equal(ROUTE_PROBE_DEFAULTS.fastWinnerGraceMs, 800);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 1. Fast healthy candidate A (20ms) triggers 800ms grace window that aborts hanging candidate B
    let bAborted = false;
    const p1 = arbitrateRoute({
      candidates: [
        { kind: 'lan', target: 'http://192.168.1.2:9119' },
        { kind: 'relay', target: 'https://inst_slow.relay.hermes.internal' },
      ],
      warmup: false,
      sampleCount: 1,
      prepareCandidate: async (cand, signal) => {
        if (cand.kind === 'relay') {
          return await new Promise((resolve) => {
            signal.addEventListener('abort', () => {
              bAborted = true;
              resolve({ ok: false, error: 'aborted' });
            }, { once: true });
          });
        }
        return { ok: true };
      },
      probe: async () => ({ ok: true, latencyMs: 20 }),
    });
    let p1Done = false;
    p1.finally(() => { p1Done = true; });
    for (let i = 0; i < 20 && !p1Done; i += 1) {
      await Promise.resolve();
    }
    t.mock.timers.tick(800);
    for (let i = 0; i < 20 && !p1Done; i += 1) {
      await Promise.resolve();
    }
    const res1 = await p1;
    assert.equal(res1.winner.kind, 'lan');
    assert.equal(bAborted, true, 'hanging straggler must be aborted after fastWinnerGraceMs');

    // 2. If candidate B finishes faster (10ms) inside grace window, B still wins fairly regardless of kind
    const p2 = arbitrateRoute({
      candidates: [
        { kind: 'lan', target: 'http://192.168.1.2:9119' },
        { kind: 'relay', target: 'https://inst_fast.relay.hermes.internal' },
      ],
      warmup: false,
      sampleCount: 1,
      prepareCandidate: async () => ({ ok: true }),
      probe: async (cand) => ({ ok: true, latencyMs: cand.kind === 'relay' ? 10 : 25 }),
    });
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    const res2 = await p2;
    assert.equal(res2.winner.kind, 'relay');
  } finally {
    t.mock.timers.reset();
  }
});
