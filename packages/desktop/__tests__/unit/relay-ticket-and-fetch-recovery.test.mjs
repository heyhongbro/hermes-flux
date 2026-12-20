import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bytesToHex,
  decodeTunnelFrame,
  encodeCanonicalPrologue,
  encodeLengthPrefixedSubstream,
  encodeNoiseNonce,
  encodeTunnelFrame,
  encodeYamuxFrame,
  generateX25519KeyPairRaw,
  NOISE_PROTOCOL_NAME,
  NoiseCipherState,
  WS_CLOSE_GATEWAY_OFFLINE,
  x25519DhRaw,
  YAMUX_FLAG_FIN,
  YAMUX_TYPE_DATA,
  YamuxParser,
} from '@hermes-flux/core';
import { createDesktopRelayHostBridge } from '../../dist/main/relayHostBridge.mjs';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';
import { createRelayBrowserBridge } from '../../../../scripts/lib/relay-browser-bridge.mjs';

const subtle = globalThis.crypto.subtle;
const toAb = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

async function sha256(bytes) {
  return new Uint8Array(await subtle.digest('SHA-256', toAb(bytes)));
}

async function hkdf2(ck, ikm) {
  const prkKey = await subtle.importKey('raw', toAb(ck), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const prk = new Uint8Array(await subtle.sign('HMAC', prkKey, toAb(ikm)));
  const okmKey = await subtle.importKey('raw', toAb(prk), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const t1 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(Uint8Array.of(1))));
  const t2In = new Uint8Array(t1.length + 1);
  t2In.set(t1);
  t2In[t1.length] = 2;
  const t2 = new Uint8Array(await subtle.sign('HMAC', okmKey, toAb(t2In)));
  return [t1, t2];
}

async function aesEnc(k, n, ad, pt) {
  const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['encrypt']);
  return new Uint8Array(
    await subtle.encrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(pt)),
  );
}

async function aesDec(k, n, ad, ct) {
  const key = await subtle.importKey('raw', toAb(k), { name: 'AES-GCM' }, false, ['decrypt']);
  return new Uint8Array(
    await subtle.decrypt({ name: 'AES-GCM', iv: toAb(n), additionalData: toAb(ad), tagLength: 128 }, key, toAb(ct)),
  );
}

function createMemorySecretStore() {
  const map = new Map();
  return {
    async setSecret(k, v) {
      map.set(k, v);
      return true;
    },
    async getSecret(k) {
      return map.get(k) ?? null;
    },
    async getSecretWithStatus(k) {
      return map.has(k) ? { status: 'ok', value: map.get(k) } : { status: 'missing' };
    },
    getFailedDecryptKeys() {
      return [];
    },
    async deleteSecret(k) {
      return map.delete(k);
    },
    async hasSecret(k) {
      return map.has(k);
    },
    async listSecretKeys() {
      return Array.from(map.keys());
    },
  };
}

function createOneTimeTicketMockPop({ instanceId, gwKp, rejectNextHandshake = false }) {
  const spentTickets = new Set();
  const transports = [];
  let shouldReject = rejectNextHandshake;

  const transportFactory = () => {
    let onMsgCb = () => {};
    let onCloseCb = () => {};
    let closed = false;
    let respSend = null;
    let respRecv = null;
    const respParser = new YamuxParser();
    let clientPub = null;
    let queue = Promise.resolve();

    const transport = {
      sendBinary(raw) {
        if (closed) return;
        queue = queue.then(async () => {
          if (closed) return;
          const tf = decodeTunnelFrame(raw);
          if (tf.body?.kind === 'authHello') {
            if (shouldReject) {
              shouldReject = false;
              onMsgCb(
                encodeTunnelFrame({
                  version: 1,
                  clientId: 'c1',
                  transportEpoch: 0,
                  body: { kind: 'authAck', value: { ok: false, popId: 'pop-1', errorCode: 'AUTH_FAILED: bad sig' } },
                }),
              );
              closed = true;
              onCloseCb(4001, 'AUTH_FAILED');
              return;
            }
            const ticketHex = Buffer.from(tf.body.value.popTicket).toString('hex');
            if (spentTickets.has(ticketHex)) {
              onMsgCb(
                encodeTunnelFrame({
                  version: 1,
                  clientId: 'c1',
                  transportEpoch: 0,
                  body: { kind: 'authAck', value: { ok: false, popId: 'pop-1', errorCode: 'AUTH_FAILED: TICKET_REPLAYED' } },
                }),
              );
              closed = true;
              onCloseCb(4001, 'TICKET_REPLAYED');
              return;
            }
            spentTickets.add(ticketHex);
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'authAck', value: { ok: true, popId: 'pop-1', errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'connectReq') {
            clientPub = tf.body.value.clientPubKey;
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'connectAck', value: { ok: true, errorCode: '' } },
              }),
            );
          } else if (tf.body?.kind === 'noiseData' && !respSend) {
            const msg1 = tf.body.value.ciphertext;
            const re = msg1.subarray(0, 32);
            const encS = msg1.subarray(32, 80);
            const encP1 = msg1.subarray(80, 96);
            const prologue = encodeCanonicalPrologue({
              version: '1',
              instanceId,
              clientPubKey: clientPub,
              gwPubKey: gwKp.publicKeyRaw,
              tunnelKind: 'client_admin',
            });
            const h0 = new Uint8Array(32);
            h0.set(NOISE_PROTOCOL_NAME);
            let ck = Uint8Array.from(h0);
            let h = await sha256(Uint8Array.from([...h0, ...prologue]));
            h = await sha256(Uint8Array.from([...h, ...gwKp.publicKeyRaw]));
            h = await sha256(Uint8Array.from([...h, ...re]));
            let k;
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, re));
            const sI = await aesDec(k, encodeNoiseNonce(0n), h, encS);
            h = await sha256(Uint8Array.from([...h, ...encS]));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(gwKp.privateKeyRaw, sI));
            await aesDec(k, encodeNoiseNonce(0n), h, encP1);
            h = await sha256(Uint8Array.from([...h, ...encP1]));
            const eR = await generateX25519KeyPairRaw();
            h = await sha256(Uint8Array.from([...h, ...eR.publicKeyRaw]));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, re));
            [ck, k] = await hkdf2(ck, await x25519DhRaw(eR.privateKeyRaw, sI));
            const encP2 = await aesEnc(k, encodeNoiseNonce(0n), h, new Uint8Array(0));
            const [cI2R, cR2I] = await hkdf2(ck, new Uint8Array(0));
            respRecv = new NoiseCipherState(cI2R);
            respSend = new NoiseCipherState(cR2I);
            const msg2 = new Uint8Array(48);
            msg2.set(eR.publicKeyRaw, 0);
            msg2.set(encP2, 32);
            onMsgCb(
              encodeTunnelFrame({
                version: 1,
                clientId: 'c1',
                transportEpoch: 0,
                body: { kind: 'noiseData', value: { ciphertext: msg2 } },
              }),
            );
          } else if (tf.body?.kind === 'noiseData' && respRecv) {
            const pt = await respRecv.decrypt(tf.body.value.ciphertext);
            for (const yf of respParser.push(pt)) {
              if (yf.frameType === YAMUX_TYPE_DATA && (yf.flags & YAMUX_FLAG_FIN) !== 0) {
                const bodyBytes = new TextEncoder().encode(JSON.stringify({ ok: true }));
                const head = encodeYamuxFrame({
                  frameType: YAMUX_TYPE_DATA,
                  flags: 0,
                  streamId: yf.streamId,
                  length: 0,
                  data: encodeLengthPrefixedSubstream({
                    payload: {
                      kind: 'httpResHead',
                      value: {
                        status: 200,
                        headers: [{ name: 'content-type', value: 'application/json' }],
                        hasBody: true,
                      },
                    },
                  }),
                });
                const bodyFrame = encodeYamuxFrame({
                  frameType: YAMUX_TYPE_DATA,
                  flags: YAMUX_FLAG_FIN,
                  streamId: yf.streamId,
                  length: 0,
                  data: encodeLengthPrefixedSubstream({
                    payload: { kind: 'httpBodyChunk', value: { data: bodyBytes, eof: true } },
                  }),
                });
                const ct1 = await respSend.encrypt(head);
                const ct2 = await respSend.encrypt(bodyFrame);
                onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct1 } } }));
                onMsgCb(encodeTunnelFrame({ version: 1, clientId: 'c1', transportEpoch: 0, body: { kind: 'noiseData', value: { ciphertext: ct2 } } }));
              }
            }
          }
        });
      },
      close(code = 1000, reason = '') {
        if (closed) return;
        closed = true;
        onCloseCb(code, reason);
      },
      emitServerClose(code, reason) {
        if (closed) return;
        closed = true;
        onCloseCb(code, reason);
      },
      onOpen(h) {
        queueMicrotask(() => h());
        return () => {};
      },
      onBinaryMessage(h) {
        onMsgCb = h;
        return () => {};
      },
      onClose(h) {
        onCloseCb = h;
        return () => {};
      },
      onError() {
        return () => {};
      },
    };
    transports.push(transport);
    return transport;
  };

  return {
    transportFactory,
    getLatestTransport: () => transports.at(-1),
    armHandshakeReject: () => {
      shouldReject = true;
    },
  };
}

function createMockAccountClient({ gwPubKeyHex, instanceId }) {
  let assignCalls = 0;
  return {
    getAssignCalls: () => assignCalls,
    login: async () => ({
      ok: true,
      user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
      sessionToken: 'sess_tok',
      expiresAtMs: Date.now() + 60_000,
    }),
    getMe: async () => ({
      ok: true,
      user: { userId: 'u1', email: 'u@test.com', displayName: null, policyId: 'default', disabled: false, hasPassword: true, createdAtMs: 1 },
      quotaPolicy: {},
      instances: [
        {
          instanceId,
          hostname: 'box',
          gwPubKeyHex,
          keyEpoch: 1,
          activePopId: 'pop-1',
          standbyPopId: null,
          activePopRegion: 'local',
          activePopHealthy: true,
          online: true,
          devices: [],
        },
      ],
      devices: [],
    }),
    authorizeDevice: async () => ({ ok: true }),
    assignClientTicket: async () => {
      assignCalls += 1;
      return {
        ok: true,
        primaryPop: { popId: 'pop-1', regionId: 'local', wsUrl: 'wss://pop1.example/ws' },
        standbyPop: null,
        popTicketB64: Buffer.from(`ticket-${assignCalls}`).toString('base64'),
        popManifestB64: Buffer.from('m').toString('base64'),
      };
    },
  };
}

test('RED->GREEN: DesktopRelayAccountService disposes zombie client on 4011 and on failed connect()', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const gwPubKeyHex = bytesToHex(gwKp.publicKeyRaw);
  const store = createMemorySecretStore();
  const relayBridge = createDesktopRelayHostBridge();
  const mockPop = createOneTimeTicketMockPop({ instanceId: 'inst_1', gwKp });
  const accountClient = createMockAccountClient({ gwPubKeyHex, instanceId: 'inst_1' });

  const svc = createDesktopRelayAccountService({
    relayBridge,
    getSecretStore: () => store,
    accountClient,
    transportFactory: mockPop.transportFactory,
  });

  try {
    await svc.login({ email: 'u@test.com', password: 'pw' });
    const c1 = await svc.connectInstance({ instanceId: 'inst_1' });
    assert.equal(c1.ok, true);
    assert.equal(accountClient.getAssignCalls(), 1);
    assert.equal(relayBridge.manager.getClient('inst_1')?.isConnected(), true);

    mockPop.getLatestTransport().emitServerClose(WS_CLOSE_GATEWAY_OFFLINE, 'GATEWAY_OFFLINE_ON_POP');
    assert.equal(
      relayBridge.manager.getClient('inst_1'),
      undefined,
      '4011 invalidation must dispose zombie client from RelayTunnelManager',
    );

    const recon = await svc.ensureConnected('https://inst_1.relay.hermes.internal');
    assert.equal(recon.ok, true);
    assert.equal(accountClient.getAssignCalls(), 2);
    assert.equal(relayBridge.manager.getClient('inst_1')?.isConnected(), true);

    // Failed handshake must not leave zombie client in manager
    const failStore = createMemorySecretStore();
    const failBridge = createDesktopRelayHostBridge();
    const failPop = createOneTimeTicketMockPop({ instanceId: 'inst_fail', gwKp, rejectNextHandshake: true });
    const failAcct = createMockAccountClient({ gwPubKeyHex, instanceId: 'inst_fail' });
    const failSvc = createDesktopRelayAccountService({
      relayBridge: failBridge,
      getSecretStore: () => failStore,
      accountClient: failAcct,
      transportFactory: failPop.transportFactory,
    });
    await failSvc.login({ email: 'u@test.com', password: 'pw' });
    const failRes = await failSvc.connectInstance({ instanceId: 'inst_fail' });
    assert.equal(failRes.ok, false);
    assert.equal(
      failBridge.manager.getClient('inst_fail'),
      undefined,
      'failed connect() must dispose client from RelayTunnelManager',
    );
  } finally {
    svc.disposeAll();
  }
});

test('RED->GREEN: 9120 relay-browser-bridge fetchImpl auto-recovers with fresh ticket after 4011', async () => {
  const gwKp = await generateX25519KeyPairRaw();
  const gwPubKeyHex = bytesToHex(gwKp.publicKeyRaw);
  const store = createMemorySecretStore();
  const relayBridge = createDesktopRelayHostBridge();
  const mockPop = createOneTimeTicketMockPop({ instanceId: 'inst_1', gwKp });
  const accountClient = createMockAccountClient({ gwPubKeyHex, instanceId: 'inst_1' });

  const svc = createDesktopRelayAccountService({
    relayBridge,
    getSecretStore: () => store,
    accountClient,
    transportFactory: mockPop.transportFactory,
  });

  const browserBridge = createRelayBrowserBridge({
    serviceOverride: { relayBridge, svc },
  });

  try {
    await svc.login({ email: 'u@test.com', password: 'pw' });

    const r1 = await browserBridge.fetchImpl('https://inst_1.relay.hermes.internal/api/providers/oauth');
    assert.equal(r1.status, 200);
    assert.deepEqual(await r1.json(), { ok: true });
    assert.equal(accountClient.getAssignCalls(), 1);

    mockPop.getLatestTransport().emitServerClose(WS_CLOSE_GATEWAY_OFFLINE, 'GATEWAY_OFFLINE_ON_POP');

    const r2 = await browserBridge.fetchImpl('https://inst_1.relay.hermes.internal/api/providers/oauth');
    assert.equal(r2.status, 200);
    assert.deepEqual(await r2.json(), { ok: true });
    assert.equal(accountClient.getAssignCalls(), 2, 'must mint a fresh POP ticket instead of replaying ticket-1');
  } finally {
    svc.disposeAll();
  }
});

test('RED->GREEN: SettingsRelayController does not freeze loadedOnce=true after offline fetch failed error', async () => {
  let remoteCalls = 0;
  let returnError = true;
  const baseUser = {
    userId: 'u_1',
    email: 'c@test.com',
    displayName: null,
    policyId: 'pro',
    disabled: false,
    hasPassword: true,
    createdAtMs: 1,
  };
  const ctrl = createSettingsRelayController({
    getState: () => ({ gatewayUrl: '', username: '', profileName: 'default' }),
    getDesktopApi: () => ({
      relayGetCachedAccountStatus: async () => ({
        loggedIn: true,
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        user: baseUser,
        deviceId: 'dev_1',
        clientPubKeyHex: 'aa'.repeat(32),
        instances: [],
      }),
      relayGetAccountStatus: async () => {
        remoteCalls += 1;
        return {
          loggedIn: true,
          controlPlaneUrl: 'https://cloud.hermesflux.com',
          user: baseUser,
          deviceId: 'dev_1',
          clientPubKeyHex: 'aa'.repeat(32),
          instances: [],
          ...(returnError ? { error: 'fetch failed (UND_ERR_SOCKET: other side closed)' } : {}),
        };
      },
    }),
    getGatewayConfigs: () => [],
    saveGatewayConfigs: () => ({ ok: true }),
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t: (k) => k,
  });

  await ctrl.hydrateCachedStatus();
  await ctrl.syncInBackground();
  assert.equal(remoteCalls, 1);
  assert.match(ctrl.getSnapshot().error || '', /UND_ERR_SOCKET/);

  returnError = false;
  await ctrl.ensureLoaded(false);
  assert.equal(remoteCalls, 2, 'opening Settings after an offline error must retry status sync');
  assert.equal(ctrl.getSnapshot().error, undefined);
});
