import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64ToBytes,
  bytesToHex,
  createRelayAccountClient,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  hexToBytes,
  normalizeControlPlaneUrl,
  RelayAccountError,
} from '../../dist/index.js';

test('normalizeControlPlaneUrl and binary hex/base64 helpers', () => {
  assert.equal(normalizeControlPlaneUrl(), DEFAULT_RELAY_CONTROL_PLANE_URL);
  assert.equal(normalizeControlPlaneUrl('https://cloud.hermesflux.com///'), 'https://cloud.hermesflux.com');
  assert.equal(normalizeControlPlaneUrl('http://23.136.188.209:18787/'), 'http://23.136.188.209:18787');
  assert.throws(() => normalizeControlPlaneUrl('ftp://invalid.example'));
  assert.throws(() => normalizeControlPlaneUrl('not a url'));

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
      if (u.endsWith('/v1/me')) {
        return new Response(
          JSON.stringify({ ok: true, user: { userId: 'usr_1' }, quotaPolicy: {}, instances: [] }),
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
  assert.equal(calls.length, 10);
});
