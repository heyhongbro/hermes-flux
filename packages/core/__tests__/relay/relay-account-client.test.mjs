import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64ToBytes,
  bytesToHex,
  convertWsToHttpUrl,
  createRelayAccountClient,
  DEFAULT_GATEWAY_WEB_PORT,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  detectWebsocketScheme,
  hexToBytes,
  normalizeControlPlaneUrl,
  RelayAccountError,
} from '../../dist/index.js';

test('normalizeControlPlaneUrl, binary hex/base64, and gateway URL helpers', () => {
  assert.equal(normalizeControlPlaneUrl(), DEFAULT_RELAY_CONTROL_PLANE_URL);
  assert.equal(normalizeControlPlaneUrl('https://cloud.hermesflux.com///'), 'https://cloud.hermesflux.com');
  assert.equal(normalizeControlPlaneUrl('http://23.136.188.209:18787/'), 'http://23.136.188.209:18787');
  assert.throws(() => normalizeControlPlaneUrl('ftp://invalid.example'));
  assert.throws(() => normalizeControlPlaneUrl('not a url'));

  assert.equal(DEFAULT_GATEWAY_WEB_PORT, 9119);
  assert.equal(detectWebsocketScheme('ws://127.0.0.1:9119/api/ws'), 'ws');
  assert.equal(detectWebsocketScheme('  WSS://gw.example.com:8443/ws  '), 'wss');
  assert.equal(detectWebsocketScheme('https://gw.example.com:9119'), null);
  assert.equal(detectWebsocketScheme('   '), null);

  assert.equal(convertWsToHttpUrl('ws://127.0.0.1:9119/api/ws'), 'http://127.0.0.1:9119/api/ws');
  assert.equal(convertWsToHttpUrl('  WSS://gw.example.com:8443/ws?a=1  '), 'https://gw.example.com:8443/ws?a=1');
  assert.equal(convertWsToHttpUrl('https://gw.example.com:9119'), 'https://gw.example.com:9119');
  assert.equal(convertWsToHttpUrl('   '), '');

  const sample = Uint8Array.from([0, 15, 16, 255]);
  assert.equal(bytesToHex(sample), '000f10ff');
  assert.deepEqual(hexToBytes('000F10ff'), sample);
  assert.throws(() => hexToBytes('xyz'));
  assert.deepEqual(base64ToBytes('AA8Q_w'), sample);
});

test('RelayAccountClient executes login, getMe, authorizeDevice, assignClientTicket, revokeDevice, logout, and surfaces RelayAccountError', async () => {
  const calls = [];
  const client = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body });
      const u = String(url);
      if (u.includes('/bad-text/')) {
        return new Response('bad gateway', { status: 502 });
      }
      if (u.includes('/bad-empty/')) {
        return new Response('', { status: 500 });
      }
      if (u.includes('/bad/')) {
        return new Response(JSON.stringify({ error: 'INVALID_CREDENTIALS' }), { status: 401 });
      }
      if (u.endsWith('/v1/auth/login')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'usr_1',
              email: 'a@b.c',
              displayName: null,
              policyId: 'default',
              disabled: false,
              hasPassword: true,
              createdAtMs: 100,
            },
            sessionToken: 'tok_1',
            expiresAtMs: 999999,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/auth/otp/request')) {
        return new Response(JSON.stringify({ ok: true, expiresInSec: 300 }), { status: 200 });
      }
      if (u.endsWith('/v1/auth/otp/verify')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              userId: 'usr_1',
              email: 'a@b.c',
              displayName: null,
              policyId: 'default',
              disabled: false,
              hasPassword: false,
              createdAtMs: 100,
            },
            sessionToken: 'tok_otp',
            expiresAtMs: 999999,
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/auth/pre-auth-keys')) {
        return new Response(
          JSON.stringify({ ok: true, preAuthKey: 'hf_pre_abc', expiresAtMs: 888888, ttlSec: 600 }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: { userId: 'usr_1' },
            quotaPolicy: {},
            usage: { monthlyBytes: 1234, limitBytes: 10000 },
            instances: [
              {
                instanceId: 'inst_1',
                hostname: 'macbook',
                displayName: 'Home Mac',
                gwPubKeyHex: 'bb'.repeat(32),
                activePopId: 'pop-cn-1',
                standbyPopId: null,
                activePopRegion: 'cn-east',
                activePopHealthy: true,
                online: true,
                lastSeenMs: 500,
                devices: [],
              },
            ],
            devices: [],
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/instances/inst_1') && init?.method === 'PATCH') {
        return new Response(
          JSON.stringify({ ok: true, instanceId: 'inst_1', displayName: 'Studio' }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/instances/inst_1') && init?.method === 'DELETE') {
        return new Response(
          JSON.stringify({ ok: true, instanceId: 'inst_1', revokedDeviceIds: ['dev_1'] }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/me/devices/dev_1') && init?.method === 'DELETE') {
        return new Response(
          JSON.stringify({ ok: true, deviceId: 'dev_1', instanceId: 'inst_1', revocationEpoch: 3 }),
          { status: 200 },
        );
      }
      if (u.endsWith('/v1/instances/inst_1/devices')) {
        return new Response(JSON.stringify({ ok: true, device: { deviceId: 'dev_1' } }), { status: 200 });
      }
      if (u.endsWith('/v1/scheduler/assign')) {
        return new Response(
          JSON.stringify({
            primaryPop: { popId: 'pop-cn-1', wsUrl: 'ws://81.68.249.159:14443', regionId: 'cn-east' },
            standbyPop: null,
            popTicketB64: 'AQID',
            popManifestB64: 'BAUG',
          }),
          { status: 200 },
        );
      }
      if (u.endsWith('/revoke')) {
        return new Response(JSON.stringify({ ok: true, deviceId: 'dev_1', revocationEpoch: 2 }), { status: 200 });
      }
      if (u.endsWith('/v1/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'INVALID_CREDENTIALS' }), { status: 401 });
    },
  });

  const login = await client.login({ email: 'a@b.c', password: 'pw' });
  assert.equal(login.sessionToken, 'tok_1');
  const me = await client.getMe({ sessionToken: 'tok_1' });
  assert.equal(me.ok, true);
  const dev = await client.authorizeDevice({
    sessionToken: 'tok_1',
    instanceId: 'inst_1',
    clientPubKeyHex: 'aa'.repeat(32),
    label: 'laptop',
  });
  assert.equal(dev.device.deviceId, 'dev_1');
  const assign = await client.assignClientTicket({
    sessionToken: 'tok_1',
    instanceId: 'inst_1',
    deviceId: 'dev_1',
    clientPubKeyHex: 'aa'.repeat(32),
    excludePopIds: ['pop-us-1'],
  });
  assert.equal(assign.primaryPop.popId, 'pop-cn-1');
  const rev = await client.revokeDevice({
    sessionToken: 'tok_1',
    instanceId: 'inst_1',
    deviceId: 'dev_1',
  });
  assert.equal(rev.revocationEpoch, 2);
  const out = await client.logout({ sessionToken: 'tok_1' });
  assert.equal(out.ok, true);

  const assign2 = await client.assignClientTicket({
    sessionToken: 'tok_1',
    instanceId: 'inst_1',
    deviceId: 'dev_1',
    clientPubKeyHex: 'aa'.repeat(32),
  });
  assert.equal(assign2.primaryPop.popId, 'pop-cn-1');

  const otpReq = await client.requestOtp({ email: '  a@b.c  ' });
  assert.equal(otpReq.ok, true);
  assert.equal(otpReq.expiresInSec, 300);

  const otpVerify = await client.verifyOtp({ email: ' a@b.c ', code: ' 123456 ' });
  assert.equal(otpVerify.sessionToken, 'tok_otp');

  const preAuthDefault = await client.createPreAuthKey({ sessionToken: 'tok_otp' });
  assert.equal(preAuthDefault.preAuthKey, 'hf_pre_abc');
  const preAuthTtl = await client.createPreAuthKey({ sessionToken: 'tok_otp', ttlSec: 600 });
  assert.equal(preAuthTtl.ttlSec, 600);

  const meEnriched = await client.getMe({ sessionToken: 'tok_otp' });
  assert.equal(meEnriched.usage?.monthlyBytes, 1234);
  assert.equal(meEnriched.instances[0].displayName, 'Home Mac');
  assert.equal(meEnriched.instances[0].online, true);

  const renamed = await client.renameInstance({
    sessionToken: 'tok_otp',
    instanceId: 'inst_1',
    displayName: 'Studio',
  });
  assert.equal(renamed.displayName, 'Studio');

  const revokedUserDev = await client.revokeUserDevice({
    sessionToken: 'tok_otp',
    deviceId: 'dev_1',
  });
  assert.equal(revokedUserDev.revocationEpoch, 3);

  const unbound = await client.unbindInstance({
    sessionToken: 'tok_otp',
    instanceId: 'inst_1',
  });
  assert.deepEqual(unbound.revokedDeviceIds, ['dev_1']);

  const otpReqCall = calls.find((c) => c.url.endsWith('/v1/auth/otp/request'));
  assert.equal(otpReqCall?.body, JSON.stringify({ email: 'a@b.c' }));
  const otpVerifyCall = calls.find((c) => c.url.endsWith('/v1/auth/otp/verify'));
  assert.equal(otpVerifyCall?.body, JSON.stringify({ email: 'a@b.c', code: '123456' }));
  const preAuthCalls = calls.filter((c) => c.url.endsWith('/v1/auth/pre-auth-keys'));
  assert.equal(preAuthCalls[0]?.body, JSON.stringify({}));
  assert.equal(preAuthCalls[1]?.body, JSON.stringify({ ttlSec: 600 }));
  assert.equal(preAuthCalls[0]?.headers?.authorization, 'Bearer tok_otp');
  const renameCall = calls.find((c) => c.url.endsWith('/v1/me/instances/inst_1') && c.method === 'PATCH');
  assert.equal(renameCall?.body, JSON.stringify({ displayName: 'Studio' }));

  await assert.rejects(
    () => client.getMe({ controlPlaneUrl: 'https://cloud.hermesflux.com/bad', sessionToken: 'bad' }),
    (err) => err instanceof RelayAccountError && err.status === 401 && err.code === 'INVALID_CREDENTIALS',
  );
  await assert.rejects(
    () => client.getMe({ controlPlaneUrl: 'https://cloud.hermesflux.com/bad-text', sessionToken: 'bad' }),
    (err) => err instanceof RelayAccountError && err.status === 502 && err.code === 'HTTP_502',
  );
  await assert.rejects(
    () => client.getMe({ controlPlaneUrl: 'https://cloud.hermesflux.com/bad-empty', sessionToken: 'bad' }),
    (err) => err instanceof RelayAccountError && err.status === 500 && err.code === 'HTTP_500',
  );
  assert.equal(calls.length, 18);
});
