import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createRelayInstanceAccessLock,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeTunnelFrame,
  encodeNoiseNonce,
  generateX25519KeyPairRaw,
  NOISE_PROTOCOL_NAME,
  RelayTunnelManager,
  x25519DhRaw,
  YamuxParser,
} from '../../dist/index.js';

function createMockUplinkPeer({ instanceId, gwKp, initialUplinkCredit, onPostHandshakeNoise }) {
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
    let onMsg = () => {};
    let onClose = () => {};
    let respSendKey = null;
    let respRecvKey = null;
    let recvNonce = 0n;
    let clientPubKey = null;
    const parser = new YamuxParser();
    let queue = Promise.resolve();

    return {
      onOpen(cb) {
        queueMicrotask(() => cb());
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
      close(code = 1000, reason = '') {
        onClose(code, reason);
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

            // Grant initial uplink credit accounting for msg1.length + desired post-handshake budget
            onMsg(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'sessionCredit', value: { creditBytes: msg1.length + initialUplinkCredit } },
              }),
            );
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
            onPostHandshakeNoise(tf.body.value.ciphertext.length);
            const pt = await aesDec(
              respRecvKey,
              encodeNoiseNonce(recvNonce++),
              new Uint8Array(0),
              tf.body.value.ciphertext,
            );
            parser.push(pt);
          }
        });
      },
    };
  };
}

test('RISK-P1-6a: RelayTunnelClient uplink strict reserve must never overshoot granted SessionCredit', async () => {
  const kpClient = await generateX25519KeyPairRaw();
  const kpGw = await generateX25519KeyPairRaw();
  const sentPostHandshakeSizes = [];

  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_red_uplink',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(1),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createMockUplinkPeer({
      instanceId: 'inst_red_uplink',
      gwKp: kpGw,
      initialUplinkCredit: 1000,
      onPostHandshakeNoise: (len) => sentPostHandshakeSizes.push(len),
    }),
  });

  try {
    await client.connect();
    const ac = new AbortController();
    const uploadPromise = client
      .fetch('/api/upload', '', {
        method: 'POST',
        body: 'x'.repeat(16_384),
        signal: ac.signal,
      })
      .catch(() => {});

    for (let i = 0; i < 15; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
      if (sentPostHandshakeSizes.reduce((acc, n) => acc + n, 0) > 1000) {
        break;
      }
    }
    ac.abort();
    await uploadPromise;

    const totalSent = sentPostHandshakeSizes.reduce((acc, n) => acc + n, 0);
    assert.ok(
      totalSent <= 1000,
      `RelayTunnelClient overshot 1000B granted uplink credit by sending ${totalSent}B (${sentPostHandshakeSizes.join(',')})`,
    );
  } finally {
    mgr.disposeAll();
  }
});

test('RISK-B2: ProtoReader.skipField must throw on truncated unknown length-delimited field instead of silently succeeding', () => {
  const valid = encodeTunnelFrame({
    version: 1,
    clientId: 'c1',
    transportEpoch: 0,
    body: { kind: 'authAck', value: { ok: true, popId: 'pop-1', errorCode: '' } },
  });

  // Append unknown field #99 wireType=2 (tag=794 -> 0x9a 0x06), declared length=500 (0xf4 0x03), only 3 bytes payload
  const malformed = new Uint8Array(valid.length + 7);
  malformed.set(valid, 0);
  malformed.set([0x9a, 0x06, 0xf4, 0x03, 0xaa, 0xbb, 0xcc], valid.length);

  assert.throws(
    () => decodeTunnelFrame(malformed),
    /Truncated|bounds|length|overflow/i,
    'decodeTunnelFrame silently accepted truncated unknown length-delimited protobuf field without bounds check',
  );
});

test('RelayInstanceAccessLock.readAfterAuthTransition reads once when idle and re-reads after mid-read transition', async () => {
  const lock = createRelayInstanceAccessLock();
  let reads = 0;
  const idleRes = await lock.readAfterAuthTransition(async () => {
    reads += 1;
    return 's1';
  });
  assert.equal(reads, 1);
  assert.equal(idleRes.value, 's1');
  assert.equal(idleRes.sessionEpoch, lock.getSessionEpoch());

  // Transition starts while first read() is awaiting storage -> must wait and re-read with post-transition epoch
  const gate = Promise.withResolvers();
  const readStarted = Promise.withResolvers();
  let seq = 0;
  const pending = lock.readAfterAuthTransition(async () => {
    seq += 1;
    if (seq === 1) {
      readStarted.resolve();
      await gate.promise;
      return 'stale-session';
    }
    return 'fresh-session';
  });
  await readStarted.promise;
  const nextEpoch = lock.bumpSessionEpoch();
  const endTransition = lock.beginAuthTransition(nextEpoch);
  gate.resolve();
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
  assert.equal(lock.isAuthTransitionActive(), true);
  endTransition();
  const afterRes = await pending;
  assert.equal(seq, 2);
  assert.equal(afterRes.value, 'fresh-session');
  assert.equal(afterRes.sessionEpoch, nextEpoch);
});
