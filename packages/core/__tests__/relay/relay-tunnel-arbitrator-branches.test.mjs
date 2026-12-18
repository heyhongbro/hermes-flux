import assert from 'node:assert/strict';
import test from 'node:test';

import {
  arbitrateRoute,
  decodeSubstreamFrame,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeNoiseNonce,
  encodeTunnelFrame,
  encodeYamuxFrame,
  evaluateRouteMerge,
  generateX25519KeyPairRaw,
  NOISE_PROTOCOL_NAME,
  probeRouteQuality,
  RelayTunnelManager,
  RouteHealthMonitor,
  sortRouteCandidates,
  WS_CLOSE_DEVICE_REVOKED,
  WS_CLOSE_GATEWAY_MIGRATED,
  WS_CLOSE_GATEWAY_OFFLINE,
  WS_CLOSE_SESSION_DISPLACED,
  x25519DhRaw,
  YAMUX_FLAG_FIN,
  YAMUX_TYPE_DATA,
  YamuxParser,
} from '../../dist/index.js';

function createNoiseResponder({ instanceId, gwKp, onSubstreamFrame, onTransportInit }) {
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
    let onError = () => {};
    let respSendKey = null;
    let respRecvKey = null;
    let sendNonce = 0n;
    let recvNonce = 0n;
    let clientPubKey = null;
    const parser = new YamuxParser();
    let queue = Promise.resolve();
    let closeThrows = false;

    const sendPlainYamux = async (streamId, subFrame, flags = 0) => {
      const yf = encodeYamuxFrame({
        frameType: YAMUX_TYPE_DATA,
        flags,
        streamId,
        length: 0,
        data: encodeLengthPrefixedSubstream(subFrame),
      });
      const ct = await aesEnc(respSendKey, encodeNoiseNonce(sendNonce++), new Uint8Array(0), yf);
      onMsg(
        encodeTunnelFrame({
          version: 1,
          clientId: 'c1',
          transportEpoch: 0,
          body: { kind: 'noiseData', value: { ciphertext: ct } },
        }),
      );
    };

    const sendEmptyFin = async (streamId) => {
      const yf = encodeYamuxFrame({
        frameType: YAMUX_TYPE_DATA,
        flags: YAMUX_FLAG_FIN,
        streamId,
        length: 0,
        data: new Uint8Array(0),
      });
      const ct = await aesEnc(respSendKey, encodeNoiseNonce(sendNonce++), new Uint8Array(0), yf);
      onMsg(
        encodeTunnelFrame({
          version: 1,
          clientId: 'c1',
          transportEpoch: 0,
          body: { kind: 'noiseData', value: { ciphertext: ct } },
        }),
      );
    };

    const sendRawFrame = (frame) => {
      onMsg(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, ...frame }));
    };

    const transport = {
      onOpen(cb) {
        onOpen = cb;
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
      onError(cb) {
        onError = cb;
        return () => {};
      },
      sendBinary(raw) {
        queue = queue.then(async () => {
          const tf = decodeTunnelFrame(raw);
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
            const pt = await aesDec(respRecvKey, encodeNoiseNonce(recvNonce++), new Uint8Array(0), tf.body.value.ciphertext);
            for (const yf of parser.push(pt)) {
              if (yf.data.length >= 4) {
                const len = new DataView(yf.data.buffer, yf.data.byteOffset, 4).getUint32(0, false);
                const sf = decodeSubstreamFrame(yf.data.subarray(4, 4 + len));
                await onSubstreamFrame?.({ streamId: yf.streamId, sf, sendPlainYamux, sendEmptyFin, sendRawFrame });
              }
            }
          }
        });
      },
      close() {
        if (closeThrows) throw new Error('close threw');
      },
      setCloseThrows(v) {
        closeThrows = v;
      },
      emitOpen() {
        onOpen();
      },
      emitClose(code, reason) {
        onClose(code, reason);
      },
      emitError(err) {
        onError(err);
      },
      emitRaw(frame) {
        sendRawFrame(frame);
      },
    };
    onTransportInit?.(transport);
    return transport;
  };
}

test('RelayTunnelClient covers default transportFactory, abortTunnel, fail, onClose variants, and non-Error inbound catch', async () => {
  const kpClient = await generateX25519KeyPairRaw();
  const kpGw = await generateX25519KeyPairRaw();

  // 1. Default transportFactory (createGlobalBinaryWsTransport) via globalThis.WebSocket mock
  const origWs = globalThis.WebSocket;
  const fakeWsInstances = [];
  globalThis.WebSocket = class FakeWs {
    constructor(url) {
      this.url = url;
      this.binaryType = '';
      this.listeners = new Map();
      fakeWsInstances.push(this);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    emit(type, ev) {
      for (const fn of this.listeners.get(type) ?? []) fn(ev);
    }
    send() {}
    close() {}
  };
  try {
    const mgrDefault = new RelayTunnelManager();
    const cDefault = mgrDefault.registerSession({
      instanceId: 'inst_default_ws',
      popWsUrl: 'wss://pop.example/ws',
      popTicket: Uint8Array.of(1),
      clientPrivKey: kpClient.privateKeyRaw,
      clientPubKey: kpClient.publicKeyRaw,
      gwPubKey: kpGw.publicKeyRaw,
    });
    const pConn = cDefault.connect();
    await Promise.resolve();
    const wsInst = fakeWsInstances[0];
    assert.ok(wsInst);
    wsInst.emit('error', {});
    await assert.rejects(() => pConn, /Relay WebSocket transport error/);
  } finally {
    globalThis.WebSocket = origWs;
  }

  // 2. abortTunnel with empty error message, close throwing, duplicate abort, and onClose after settled
  let currentTransport = null;
  const mgr = new RelayTunnelManager();
  const client1 = mgr.registerSession({
    instanceId: 'inst_abort',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: () => {
      let onErr = () => {};
      let onCls = () => {};
      const t = {
        onOpen: () => () => {},
        onBinaryMessage: () => () => {},
        onClose: (cb) => { onCls = cb; return () => {}; },
        onError: (cb) => { onErr = cb; return () => {}; },
        sendBinary: () => {},
        close: () => { throw new Error('already closed'); },
        fireError: (e) => onErr(e),
        fireClose: (c, r) => onCls(c, r),
      };
      currentTransport = t;
      return t;
    },
  });
  const pAbort = client1.connect();
  currentTransport.fireError(new Error(''));
  currentTransport.fireError(new Error('duplicate'));
  currentTransport.fireClose(1006, '');
  await assert.rejects(() => pAbort, /^Error$/);

  // 3. authAck failure followed by onClose (hits fail() settled guard & onClose !settled false)
  let invalidated = [];
  const client2 = mgr.registerSession({
    instanceId: 'inst_auth_fail',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    onTunnelInvalidated: (code, reason) => invalidated.push({ code, reason }),
    transportFactory: () => {
      let onOpen = () => {};
      let onMsg = () => {};
      let onCls = () => {};
      const t = {
        onOpen: (cb) => { onOpen = cb; return () => {}; },
        onBinaryMessage: (cb) => { onMsg = cb; return () => {}; },
        onClose: (cb) => { onCls = cb; return () => {}; },
        onError: () => () => {},
        sendBinary: () => {
          onMsg(
            encodeTunnelFrame({
              version: 1,
              clientId: 'c1',
              transportEpoch: 0,
              body: { kind: 'authAck', value: { ok: false, popId: '', errorCode: 'BAD_TICKET' } },
            }),
          );
        },
        close: () => {},
        fireOpen: () => onOpen(),
        fireClose: (c, r) => onCls(c, r),
      };
      currentTransport = t;
      return t;
    },
  });
  const pAuthFail = client2.connect();
  currentTransport.fireOpen();
  await assert.rejects(() => pAuthFail, /AUTH_FAILED/);
  currentTransport.fireClose(WS_CLOSE_GATEWAY_OFFLINE, '');

  // 4. Handshake complete -> empty body frame (line 325), onQuotaState throwing non-Error (line 460), and abortTunnel after settled (line 264)
  let transport4 = null;
  const client4 = mgr.registerSession({
    instanceId: 'inst_inbound_err',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    onQuotaState: () => {
      throw 'quota-string-error';
    },
    transportFactory: createNoiseResponder({
      instanceId: 'inst_inbound_err',
      gwKp: kpGw,
      onTransportInit: (t) => {
        transport4 = t;
      },
    }),
  });
  const p4 = client4.connect();
  transport4.emitOpen();
  await p4;
  // Empty body frame
  transport4.emitRaw({});
  // quotaState throws non-Error -> inboundQueue catch -> abortTunnel after settled
  transport4.emitRaw({
    body: {
      kind: 'quotaState',
      value: {
        throttled: false,
        sustainedBps: 1000,
        throttledBps: 500,
        recommendedChunkBytes: 4096,
        recommendedWindowBytes: 8192,
        monthlyRemainingBytes: 100,
        attachmentWarnBytes: 100,
      },
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  // 5. onClose with GATEWAY_MIGRATED / GATEWAY_OFFLINE and disposeSession missing
  let transport5 = null;
  const migratedEvents = [];
  const client5 = mgr.registerSession({
    instanceId: 'inst_migrated',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    onTunnelInvalidated: (c, r) => migratedEvents.push({ c, r }),
    transportFactory: createNoiseResponder({
      instanceId: 'inst_migrated',
      gwKp: kpGw,
      onTransportInit: (t) => {
        transport5 = t;
      },
    }),
  });
  const p5 = client5.connect();
  transport5.emitOpen();
  await p5;
  transport5.emitClose(WS_CLOSE_GATEWAY_MIGRATED, '');
  assert.deepEqual(migratedEvents, [{ c: WS_CLOSE_GATEWAY_MIGRATED, r: '' }]);
  assert.equal(mgr.disposeSession('nonexistent_inst'), false);
  mgr.disposeAll();
});

test('RelayTunnelClient covers sendCredit backpressure waiters, fetch headers/streams/abort, and RPC socket edge cases', async () => {
  const kpClient = await generateX25519KeyPairRaw();
  const kpGw = await generateX25519KeyPairRaw();

  // 1. Send credit backpressure + wakeSendCreditWaiters + ws !== this.ws disconnect error
  let tCredit = null;
  const mgr = new RelayTunnelManager();
  const cCredit = mgr.registerSession({
    instanceId: 'inst_credit',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createNoiseResponder({
      instanceId: 'inst_credit',
      gwKp: kpGw,
      onTransportInit: (t) => {
        tCredit = t;
      },
      onSubstreamFrame: async ({ streamId, sf, sendPlainYamux }) => {
        if (sf.payload?.kind === 'httpReqHead') {
          await sendPlainYamux(streamId, {
            payload: {
              kind: 'httpResHead',
              value: {
                status: 200,
                headers: [
                  { name: 'X-Ok', value: 'yes' },
                  { name: 'Invalid Header\nName', value: 'bad' },
                ],
                hasBody: true,
              },
            },
          });
          await sendPlainYamux(streamId, {
            payload: { kind: 'httpBodyChunk', value: { data: new Uint8Array([65, 66]), eof: true } },
          }, YAMUX_FLAG_FIN);
        }
      },
    }),
  });
  const pConnCredit = cCredit.connect();
  tCredit.emitOpen();
  await pConnCredit;

  // Send sessionCredit equal to msg1 length (96) -> leaves 0 credit, so pReq1 blocks in sendCreditWaiters until replenished
  tCredit.emitRaw({ body: { kind: 'sessionCredit', value: { creditBytes: 96 } } });

  const adapter = mgr.createFetchAdapter(async () => new Response('fallback', { status: 200 }));
  // Non-relay fallback
  assert.equal(await (await adapter('https://direct.example/ok')).text(), 'fallback');

  // Request 1 blocks in sendCreditWaiters until replenished (strict pre-reservation never sends with 0 credit)
  const pReq1 = adapter('https://inst_credit.relay.hermes.internal/one', {
    headers: new Headers({ 'X-Hdr': '1' }),
  });
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  tCredit.emitRaw({ body: { kind: 'sessionCredit', value: { creditBytes: 65536 } } });
  const r1 = await pReq1;
  assert.equal(await r1.text(), 'AB');

  // Request 2 succeeds using the replenished sessionCredit
  const r2 = await adapter('https://inst_credit.relay.hermes.internal/two', {
    headers: [['X-Arr', '2']],
  });
  assert.equal(await r2.text(), 'AB');

  // Request 3 blocks in sendCreditWaiters, then client.dispose() wakes waiter -> throws 'Relay tunnel disconnected'
  tCredit.emitRaw({ body: { kind: 'sessionCredit', value: { creditBytes: -100000 } } });
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  const pReq3 = cCredit.fetch('/three', '', { method: 'POST', body: 'hi' });
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  cCredit.dispose();
  await assert.rejects(() => pReq3, /Relay tunnel disconnected/);

  // 2. Fetch stream edge cases: empty payload, streamError after headers, onClose after headers with/without reason, abort during connect & after headers
  let tStream = null;
  let streamMode = 'err_after_head';
  const cStream = mgr.registerSession({
    instanceId: 'inst_stream',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createNoiseResponder({
      instanceId: 'inst_stream',
      gwKp: kpGw,
      onTransportInit: (t) => {
        tStream = t;
      },
      onSubstreamFrame: async ({ streamId, sf, sendPlainYamux, sendEmptyFin }) => {
        if (sf.payload?.kind !== 'httpReqHead') return;
        if (streamMode === 'close_before_head_empty') {
          await sendEmptyFin(streamId);
          return;
        }
        await sendPlainYamux(streamId, {
          payload: { kind: 'httpResHead', value: { status: 200, headers: [], hasBody: true } },
        });
        if (streamMode === 'err_after_head') {
          await sendPlainYamux(streamId, {
            payload: { kind: 'streamError', value: { code: 'E_STREAM', message: 'mid-stream fail' } },
          });
        } else if (streamMode === 'close_after_head_clean') {
          await sendPlainYamux(streamId, {}); // empty sf.payload (line 550)
          await sendEmptyFin(streamId);
        }
      },
    }),
  });
  const pStreamConn = cStream.connect();
  tStream.emitOpen();
  await pStreamConn;

  // streamError after headers -> response stream reader rejects
  const resErrAfter = await cStream.fetch('/s1', '');
  await assert.rejects(() => resErrAfter.text(), /E_STREAM: mid-stream fail/);

  // onClose without reason after headers -> closes cleanly
  streamMode = 'close_after_head_clean';
  const resClean = await cStream.fetch('/s2', '');
  assert.equal(await resClean.text(), '');

  // onClose without reason before headers -> rejects with default message
  streamMode = 'close_before_head_empty';
  await assert.rejects(() => cStream.fetch('/s3', ''), /closed before headers/);

  // Abort after headers received (hits streamController.error(err) in onAbortListener)
  streamMode = 'hold_open';
  const acAfter = new AbortController();
  const resHold = await cStream.fetch('/s4', '', { signal: acAfter.signal });
  acAfter.abort();
  await assert.rejects(() => resHold.text(), /Relay fetch aborted/);

  // Signal becomes aborted right before line 629 (custom signal getter)
  let checks = 0;
  const fakeSignal = {
    get aborted() {
      checks += 1;
      return checks >= 3;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  await assert.rejects(() => cStream.fetch('/s5', '', { signal: fakeSignal }), /Relay fetch aborted/);

  // Signal aborts during connect() and connect resolves synchronously first -> line 487
  const acRace = new AbortController();
  let raceChecks = 0;
  const raceSignal = {
    get aborted() {
      raceChecks += 1;
      return raceChecks === 2;
    },
    addEventListener() {},
    removeEventListener() {},
  };
  await assert.rejects(() => cStream.fetch('/s6', '', { signal: raceSignal }), /Relay fetch aborted/);
  assert.ok(acRace);

  // 3. openRpcSocket branches: empty sf.payload, binary vs text wsFrame, wsClose from peer, double close, displaced/revoked emitClose
  let tRpc = null;
  const cRpc = mgr.registerSession({
    instanceId: 'inst_rpc',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createNoiseResponder({
      instanceId: 'inst_rpc',
      gwKp: kpGw,
      onTransportInit: (t) => {
        tRpc = t;
      },
      onSubstreamFrame: async ({ streamId, sf, sendPlainYamux }) => {
        if (sf.payload?.kind === 'wsOpen') {
          await sendPlainYamux(streamId, {}); // empty payload (line 749)
          await sendPlainYamux(streamId, { payload: { kind: 'wsOpenAck', value: { ok: true, status: 101, errorMessage: '' } } });
          await sendPlainYamux(streamId, { payload: { kind: 'wsFrame', value: { isBinary: true, data: Uint8Array.of(1, 2, 3) } } });
          await sendPlainYamux(streamId, { payload: { kind: 'wsFrame', value: { isBinary: false, data: new TextEncoder().encode('txt') } } });
          await sendPlainYamux(streamId, { payload: { kind: 'wsClose', value: { code: 1000, reason: 'peer-bye' } } });
        }
      },
    }),
  });
  const pRpcConn = cRpc.connect();
  tRpc.emitOpen();
  await pRpcConn;

  const sock = mgr.openRpcSocketForUrl('https://inst_rpc.relay.hermes.internal/api/ws');
  const msgs = [];
  const closes = [];
  await new Promise((resolve) => {
    sock.onmessage = (ev) => msgs.push(ev.data);
    sock.onclose = (ev) => {
      closes.push(ev);
      resolve();
    };
  });
  assert.equal(msgs[0] instanceof Uint8Array, true);
  assert.equal(msgs[1], 'txt');
  assert.deepEqual(closes[0], { code: 1000, reason: 'peer-bye' });
  // Double close hits readyState === CLOSED early return
  sock.close(1000, 'again');

  // emitClose when displaced / revoked / lastCloseCode without explicit code/reason
  const cDisp = mgr.registerSession({
    instanceId: 'inst_disp',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createNoiseResponder({
      instanceId: 'inst_disp',
      gwKp: kpGw,
      onTransportInit: (t) => {
        queueMicrotask(() => t.emitClose(WS_CLOSE_SESSION_DISPLACED, 'displaced'));
      },
    }),
  });
  const dispSock = cDisp.openRpcSocket('/ws', '');
  const dispClose = await new Promise((resolve) => {
    dispSock.onclose = resolve;
  });
  assert.equal(dispClose.code, WS_CLOSE_SESSION_DISPLACED);
  assert.equal(dispClose.reason, 'SESSION_DISPLACED');

  const cRev = mgr.registerSession({
    instanceId: 'inst_rev',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createNoiseResponder({
      instanceId: 'inst_rev',
      gwKp: kpGw,
      onTransportInit: (t) => {
        queueMicrotask(() => t.emitClose(WS_CLOSE_DEVICE_REVOKED, 'revoked'));
      },
    }),
  });
  const revSock = cRev.openRpcSocket('/ws', '');
  const revClose = await new Promise((resolve) => {
    revSock.onclose = resolve;
  });
  assert.equal(revClose.code, WS_CLOSE_DEVICE_REVOKED);
  assert.equal(revClose.reason, 'DEVICE_REVOKED');

  const cLast = mgr.registerSession({
    instanceId: 'inst_last',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createNoiseResponder({
      instanceId: 'inst_last',
      gwKp: kpGw,
      onTransportInit: (t) => {
        queueMicrotask(() => t.emitClose(4001, ''));
      },
    }),
  });
  const lastSock = cLast.openRpcSocket('/ws', '');
  const lastClose = await new Promise((resolve) => {
    lastSock.onclose = resolve;
  });
  assert.deepEqual(lastClose, { code: 4001 });

  // openRpcSocket when connect resolves but dispose() clears mux before .then() runs (line 746)
  let tNullMux = null;
  const cNullMux = mgr.registerSession({
    instanceId: 'inst_null_mux',
    popWsUrl: 'wss://pop.example/ws',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createNoiseResponder({
      instanceId: 'inst_null_mux',
      gwKp: kpGw,
      onTransportInit: (t) => {
        tNullMux = t;
      },
    }),
  });
  const pNullConn = cNullMux.connect();
  tNullMux.emitOpen();
  await pNullConn;
  const nullMuxSock = cNullMux.openRpcSocket('/ws', '');
  cNullMux.dispose();
  const nullMuxClose = await new Promise((resolve) => {
    nullMuxSock.onclose = resolve;
  });
  assert.deepEqual(nullMuxClose, {});

  mgr.disposeAll();
});

test('routeArbitrator covers unknown routeRank, timeout/rem<=0, cache retry fallback, tie-breakers, RouteHealthMonitor defaults, and evaluateRouteMerge', async (t) => {
  // 1. sortRouteCandidates with unknown kind and equal kind undefined priority
  const sorted = sortRouteCandidates([
    { kind: 'unknown-a', target: 'u1' },
    { kind: 'unknown-b', target: 'u2', priority: 1 },
    { kind: 'lan', target: 'l1' },
    { kind: 'lan', target: 'l2' },
  ]);
  assert.equal(sorted[0].kind, 'lan');
  assert.equal(sorted[2].kind, 'unknown-a');

  // 2. probeRouteQuality: rem <= 0 during sample loop & aborted parent signal
  const origDateNow = Date.now;
  let fakeNow = 1000;
  Date.now = () => fakeNow;
  try {
    const expiredRes = await probeRouteQuality({
      candidate: { kind: 'lan', target: 'http://192.168.1.5:9119' },
      sampleCount: 3,
      singleProbeTimeoutMs: 50,
      routeTotalTimeoutMs: 50,
      probe: async () => {
        fakeNow += 100; // exceed routeDeadline before sample 0
        return { ok: true, latencyMs: 5 };
      },
    });
    assert.equal(expiredRes.ok, false);
  } finally {
    Date.now = origDateNow;
  }

  // 3. arbitrateRoute cache hit without metadata
  const cacheHitNoMeta = await arbitrateRoute({
    candidates: [{ kind: 'lan', target: 'http://192.168.1.5:9119' }],
    cachedTarget: 'http://192.168.1.5:9119',
    probe: async () => ({ ok: true, latencyMs: 7 }),
  });
  assert.equal(cacheHitNoMeta.usedCache, true);
  assert.equal('metadata' in cacheHitNoMeta, false);

  // 4. arbitrateRoute: cachedTarget fails fast probe, primaryBatch fails, fallback retries failedCachedCand and succeeds; then also fails
  let retryCalls = 0;
  const retriedWin = await arbitrateRoute({
    candidates: [
      { kind: 'lan', target: 'http://cached.local' },
      { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
    ],
    cachedTarget: 'http://cached.local',
    sampleCount: 1,
    warmup: false,
    probe: async (cand) => {
      if (cand.target === 'http://cached.local') {
        retryCalls += 1;
        return retryCalls === 1 ? { ok: false, latencyMs: 0, error: 'cold fail' } : { ok: true, latencyMs: 9 };
      }
      return { ok: false, latencyMs: 0, error: 'relay down' };
    },
  });
  assert.equal(retriedWin.winner.target, 'http://cached.local');
  assert.equal(retryCalls, 2);

  await assert.rejects(
    () =>
      arbitrateRoute({
        candidates: [
          { kind: 'lan', target: 'http://cached.local' },
          { kind: 'relay', target: 'https://inst_1.relay.hermes.internal' },
        ],
        cachedTarget: 'http://cached.local',
        sampleCount: 1,
        warmup: false,
        probe: async () => ({ ok: false, latencyMs: 0 }),
      }),
    /All routes failed \(All route probe samples failed\)/,
  );

  // 5. arbitrateRoute tie-breaker with equal tier, score, and kind (priority undefined)
  const tied = await arbitrateRoute({
    candidates: [
      { kind: 'lan', target: 'http://a.local' },
      { kind: 'lan', target: 'http://b.local', priority: 2 },
    ],
    sampleCount: 1,
    warmup: false,
    probe: async () => ({ ok: true, latencyMs: 10 }),
  });
  assert.equal(tied.winner.target, 'http://a.local');

  // 6. RouteHealthMonitor defaults + missing nowMs/rttMs + empty backoffScheduleMs fallback
  const monDefault = new RouteHealthMonitor();
  const s1 = monDefault.recordSample({ ok: true });
  assert.equal(s1.degraded, false);
  monDefault.recordReprobeOutcome({ switched: false });

  const monEmptyBackoff = new RouteHealthMonitor({
    highRttMs: 100,
    consecutiveHighRttCount: 1,
    windowSize: 3,
    lossTriggerCount: 1,
    backoffScheduleMs: [],
  });
  const decHigh = monEmptyBackoff.recordSample({ ok: true, rttMs: 200, nowMs: 1000 });
  assert.equal(decHigh.degraded, true);
  monEmptyBackoff.recordReprobeOutcome({ switched: false, nowMs: 2000 });
  assert.equal(monEmptyBackoff.getBackoffUntilMs(), 2000 + 600_000);

  // 7. evaluateRouteMerge with null / undefined / empty / matching / colliding fingerprints
  assert.equal(evaluateRouteMerge({}), 'separate');
  assert.equal(evaluateRouteMerge({ existingInstallId: 'ins_1', incomingInstallId: null }), 'separate');
  assert.equal(
    evaluateRouteMerge({
      existingInstallId: 'ins_1',
      incomingInstallId: 'ins_1',
      existingFingerprint: null,
      incomingFingerprint: 'fp',
    }),
    'separate',
  );
  assert.equal(
    evaluateRouteMerge({
      existingInstallId: 'ins_1',
      incomingInstallId: 'ins_1',
      existingFingerprint: 'FP_A',
      incomingFingerprint: 'fp_a',
    }),
    'merge',
  );
  assert.equal(
    evaluateRouteMerge({
      existingInstallId: 'ins_1',
      incomingInstallId: 'ins_1',
      existingFingerprint: 'fp_a',
      incomingFingerprint: 'fp_b',
    }),
    'collision_block',
  );

  t.mock.timers.reset();
});
