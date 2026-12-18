import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clampAgentVersion,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeNoiseNonce,
  encodeTunnelFrame,
  generateX25519KeyPairRaw,
  MAX_AGENT_VERSION_LEN,
  negotiateTransportProfile,
  NOISE_PROTOCOL_NAME,
  RelayTunnelManager,
  TRANSPORT_PROFILE_V1,
  TRANSPORT_PROFILE_V2,
  x25519DhRaw,
} from '../../dist/index.js';

function createCompatMockPeer({
  instanceId,
  gwKp,
  ackMode,
  onAuthHello,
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
    let onMsg = () => {};
    let onClose = () => {};
    let respSendKey = null;
    let clientPubKey = null;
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
            onAuthHello?.(tf.body.value);
            if (ackMode.kind === 'legacy_v1') {
              onMsg(
                encodeTunnelFrame({
                  version: 1,
                  clientId: 'c-v1',
                  transportEpoch: 0,
                  body: { kind: 'authAck', value: { ok: true, popId: 'pop-v1', errorCode: '' } },
                }),
              );
            } else if (ackMode.kind === 'v2') {
              onMsg(
                encodeTunnelFrame({
                  version: 1,
                  clientId: 'c-v2',
                  transportEpoch: 0,
                  body: {
                    kind: 'authAck',
                    value: {
                      ok: true,
                      popId: 'pop-v2',
                      errorCode: '',
                      transportProfile: ackMode.profile,
                      agentVersion: ackMode.agentVersion,
                    },
                  },
                }),
              );
            } else if (ackMode.kind === 'future_unknown') {
              const base = encodeTunnelFrame({
                version: 1,
                clientId: 'c-v99',
                transportEpoch: 0,
                body: {
                  kind: 'authAck',
                  value: {
                    ok: true,
                    popId: 'pop-v99',
                    errorCode: '',
                    transportProfile: 99,
                    agentVersion: `relay-pop/${'x'.repeat(200)}`,
                  },
                },
              });
              // Append valid unknown root fields covering wireTypes 0, 1, 2, 5:
              // tag 96 wt=0 -> [0x80,0x06, 0x2a]
              // tag 97 wt=1 (8 bytes) -> [0x89,0x06, 1..8]
              // tag 98 wt=2 (len 2) -> [0x92,0x06, 0x02, 0xaa, 0xbb]
              // tag 99 wt=5 (4 bytes) -> [0x9d,0x06, 1..4]
              const extra = Uint8Array.of(
                0x80, 0x06, 0x2a,
                0x89, 0x06, 1, 2, 3, 4, 5, 6, 7, 8,
                0x92, 0x06, 0x02, 0xaa, 0xbb,
                0x9d, 0x06, 1, 2, 3, 4,
              );
              const merged = new Uint8Array(base.length + extra.length);
              merged.set(base, 0);
              merged.set(extra, base.length);
              onMsg(merged);
            }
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
            const [, cR2I] = await hk2(ck, new Uint8Array(0));
            respSendKey = cR2I;

            onMsg(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'sessionCredit', value: { creditBytes: msg1.length + 65_536 } },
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
          }
        });
      },
    };
  };
}

test('Part B wire codec: AuthHello/AuthAck transportProfile & bounded agentVersion roundtrip and negotiation', () => {
  assert.equal(TRANSPORT_PROFILE_V1, 1);
  assert.equal(TRANSPORT_PROFILE_V2, 2);
  assert.equal(MAX_AGENT_VERSION_LEN, 64);

  assert.equal(negotiateTransportProfile(2, 0), 1);
  assert.equal(negotiateTransportProfile(2, 1), 1);
  assert.equal(negotiateTransportProfile(2, 2), 2);
  assert.equal(negotiateTransportProfile(2, 99), 2);
  assert.equal(negotiateTransportProfile(1, 2), 1);

  const clamped = clampAgentVersion(`client/\r\n\x00${'中'.repeat(40)}`);
  assert.ok(!/[\x00-\x1f\x7f]/.test(clamped));
  assert.ok(new TextEncoder().encode(clamped).length <= MAX_AGENT_VERSION_LEN);

  const helloRaw = encodeTunnelFrame({
    version: 1,
    clientId: '',
    transportEpoch: 0,
    body: {
      kind: 'authHello',
      value: {
        popTicket: Uint8Array.of(9, 8, 7),
        transportProfile: TRANSPORT_PROFILE_V2,
        agentVersion: clamped,
      },
    },
  });
  const helloDec = decodeTunnelFrame(helloRaw);
  assert.equal(helloDec.body?.kind, 'authHello');
  assert.equal(helloDec.body.value.transportProfile, TRANSPORT_PROFILE_V2);
  assert.equal(helloDec.body.value.agentVersion, clamped);

  const ackRaw = encodeTunnelFrame({
    version: 1,
    clientId: 'cli#1',
    transportEpoch: 0,
    body: {
      kind: 'authAck',
      value: {
        ok: true,
        popId: 'pop-1',
        errorCode: '',
        transportProfile: TRANSPORT_PROFILE_V2,
        agentVersion: 'relay-pop/0.1.1',
      },
    },
  });
  const ackDec = decodeTunnelFrame(ackRaw);
  assert.equal(ackDec.body?.kind, 'authAck');
  assert.equal(ackDec.body.value.transportProfile, TRANSPORT_PROFILE_V2);
  assert.equal(ackDec.body.value.agentVersion, 'relay-pop/0.1.1');
});

test('Part B client compat: negotiates V1 with legacy V1 POP and connects cleanly', async () => {
  const kpClient = await generateX25519KeyPairRaw();
  const kpGw = await generateX25519KeyPairRaw();
  let seenHello = null;

  const mgr = new RelayTunnelManager();
  const client = mgr.registerSession({
    instanceId: 'inst_partb_v1',
    popWsUrl: 'ws://mock.local',
    popTicket: Uint8Array.of(1, 2),
    clientPrivKey: kpClient.privateKeyRaw,
    clientPubKey: kpClient.publicKeyRaw,
    gwPubKey: kpGw.publicKeyRaw,
    transportFactory: createCompatMockPeer({
      instanceId: 'inst_partb_v1',
      gwKp: kpGw,
      ackMode: { kind: 'legacy_v1' },
      onAuthHello: (v) => {
        seenHello = v;
      },
    }),
  });

  try {
    await client.connect();
    assert.ok(seenHello);
    assert.equal(seenHello.transportProfile, TRANSPORT_PROFILE_V2);
    assert.ok(typeof seenHello.agentVersion === 'string' && seenHello.agentVersion.length > 0);
    assert.ok(new TextEncoder().encode(seenHello.agentVersion).length <= MAX_AGENT_VERSION_LEN);
    assert.equal(client.getNegotiatedTransportProfile(), TRANSPORT_PROFILE_V1);
    assert.equal(client.getPopAgentVersion(), '');
  } finally {
    mgr.disposeAll();
  }
});

test('Part B client compat: negotiates V2, downgraded V1, and future V99 POP with bounded metadata', async () => {
  const scenarios = [
    { name: 'v2', ackMode: { kind: 'v2', profile: 2, agentVersion: 'relay-pop/0.1.1' }, expectedProfile: 2, exactVer: 'relay-pop/0.1.1' },
    { name: 'downgraded', ackMode: { kind: 'v2', profile: 1, agentVersion: 'relay-pop/0.1.1' }, expectedProfile: 1, exactVer: 'relay-pop/0.1.1' },
    { name: 'future_unknown', ackMode: { kind: 'future_unknown' }, expectedProfile: 2, exactVer: null },
  ];

  for (const s of scenarios) {
    const kpClient = await generateX25519KeyPairRaw();
    const kpGw = await generateX25519KeyPairRaw();
    const mgr = new RelayTunnelManager();
    const client = mgr.registerSession({
      instanceId: `inst_partb_${s.name}`,
      popWsUrl: 'ws://mock.local',
      popTicket: Uint8Array.of(3, 4),
      clientPrivKey: kpClient.privateKeyRaw,
      clientPubKey: kpClient.publicKeyRaw,
      gwPubKey: kpGw.publicKeyRaw,
      transportFactory: createCompatMockPeer({
        instanceId: `inst_partb_${s.name}`,
        gwKp: kpGw,
        ackMode: s.ackMode,
      }),
    });

    try {
      await client.connect();
      assert.equal(client.getNegotiatedTransportProfile(), s.expectedProfile, s.name);
      const popVer = client.getPopAgentVersion();
      if (s.exactVer !== null) {
        assert.equal(popVer, s.exactVer, s.name);
      } else {
        assert.ok(popVer.startsWith('relay-pop/'), s.name);
        assert.ok(new TextEncoder().encode(popVer).length <= MAX_AGENT_VERSION_LEN, s.name);
      }
    } finally {
      mgr.disposeAll();
    }
  }
});

test('Part B wire security: malformed unknown fields in AuthAck still fail closed', () => {
  const valid = encodeTunnelFrame({
    version: 1,
    clientId: 'c1',
    transportEpoch: 0,
    body: {
      kind: 'authAck',
      value: { ok: true, popId: 'pop-1', errorCode: '', transportProfile: 2, agentVersion: 'relay-pop/0.1.1' },
    },
  });
  const badLen = new Uint8Array(valid.length + 5);
  badLen.set(valid, 0);
  badLen.set([0x9a, 0x06, 0x64, 0xaa, 0xbb], valid.length);
  assert.throws(() => decodeTunnelFrame(badLen), /Truncated|bounds|length/i);

  const overlongVarint = new Uint8Array(valid.length + 14);
  overlongVarint.set(valid, 0);
  overlongVarint.set([0x80, 0x06, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x01], valid.length);
  assert.throws(() => decodeTunnelFrame(overlongVarint), /overflow|Varint|malformed/i);
});
