import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64ToBytes,
  buildOtpChallengeUrl,
  bytesToHex,
  convertWsToHttpUrl,
  createRelayAccountClient,
  DEFAULT_GATEWAY_WEB_PORT,
  DEFAULT_RELAY_CONTROL_PLANE_URL,
  detectWebsocketScheme,
  hexToBytes,
  LEGACY_RELAY_CONTROL_PLANE_URL,
  migrateLegacyControlPlaneUrl,
  normalizeControlPlaneUrl,
  parseOtpChallengeCallbackUrl,
  parseOtpChallengeError,
  parseOtpRateLimitRetryAfter,
  RelayAccountError,
} from '../../dist/index.js';

test('normalizeControlPlaneUrl, binary hex/base64, and gateway URL helpers', () => {
  assert.equal(DEFAULT_RELAY_CONTROL_PLANE_URL, 'https://broker.hermesflux.com');
  assert.equal(normalizeControlPlaneUrl(), DEFAULT_RELAY_CONTROL_PLANE_URL);
  assert.equal(normalizeControlPlaneUrl('https://cloud.hermesflux.com///'), 'https://cloud.hermesflux.com');
  assert.equal(migrateLegacyControlPlaneUrl(LEGACY_RELAY_CONTROL_PLANE_URL), 'https://broker.hermesflux.com');
  assert.equal(migrateLegacyControlPlaneUrl('https://cloud.hermesflux.com///'), 'https://broker.hermesflux.com');
  assert.equal(migrateLegacyControlPlaneUrl('http://23.136.188.209:18787/'), 'http://23.136.188.209:18787');
  assert.equal(migrateLegacyControlPlaneUrl(), 'https://broker.hermesflux.com');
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

test('TC-SW-P0-05: OTP step-up challenge helpers: requestOtp metadata, error parsers, URL builder, and callback parsers', async () => {
  const seen = [];
  let mode = 'challenge';
  const client = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      seen.push({
        url: String(url),
        headers: init?.headers || {},
        body: JSON.parse(String(init?.body || '{}')),
      });
      if (mode === 'challenge') {
        return new Response(
          JSON.stringify({
            error: 'CHALLENGE_REQUIRED',
            reason: 'EMAIL_RESEND',
            challengeUrl: '/auth/challenge',
            siteKey: '0x4AAA_SITE',
          }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      if (mode === 'captcha_failed') {
        return new Response(
          JSON.stringify({ error: 'CAPTCHA_FAILED', siteKey: '0x4AAA_SITE' }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      if (mode === 'rate_limit') {
        return new Response(
          JSON.stringify({ error: 'OTP_RATE_LIMITED', reason: 'COOLDOWN', retryAfterSec: 42 }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: '7K2P' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  await assert.rejects(
    () => client.requestOtp({ email: 'u@example.com', platform: 'desktop', appVersion: '0.1.4' }),
    (err) => {
      const info = parseOtpChallengeError(err);
      assert.deepEqual(info, {
        reason: 'EMAIL_RESEND',
        challengeUrl: '/auth/challenge',
        siteKey: '0x4AAA_SITE',
        isRetryAfterFailure: false,
      });
      assert.equal(parseOtpRateLimitRetryAfter(err), null);
      return true;
    },
  );
  assert.deepEqual(seen[0].body, {
    email: 'u@example.com',
    platform: 'desktop',
    appVersion: '0.1.4',
  });

  mode = 'captcha_failed';
  await assert.rejects(
    () => client.requestOtp({ email: 'u@example.com', turnstileToken: 'bad-tok' }),
    (err) => {
      const info = parseOtpChallengeError(err);
      assert.deepEqual(info, {
        reason: 'CAPTCHA_FAILED',
        challengeUrl: '/auth/challenge',
        siteKey: '0x4AAA_SITE',
        isRetryAfterFailure: true,
      });
      return true;
    },
  );
  assert.equal(seen[1].body.turnstileToken, 'bad-tok');

  mode = 'rate_limit';
  await assert.rejects(
    () => client.requestOtp({ email: 'u@example.com' }),
    (err) => {
      assert.equal(parseOtpChallengeError(err), null);
      assert.equal(parseOtpRateLimitRetryAfter(err), 42);
      return true;
    },
  );

  mode = 'ok';
  const okRes = await client.requestOtp({ email: 'u@example.com', turnstileToken: 'good-tok' });
  assert.deepEqual(okRes, { ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: '7K2P' });

  // Non-challenge errors & cross-bundle structural RelayAccountError variants
  assert.equal(parseOtpChallengeError(new Error('plain')), null);
  assert.equal(parseOtpChallengeError(new RelayAccountError('forbidden', 403, 'FORBIDDEN')), null);
  assert.equal(parseOtpRateLimitRetryAfter(new RelayAccountError('locked', 429, 'OTP_LOCKED')), null);

  const crossBundleChal = Object.assign(new Error('cb'), {
    name: 'RelayAccountError',
    status: 403,
    code: 'CHALLENGE_REQUIRED',
    details: { reason: 'IP_HIGH_FREQ', challengeUrl: 'https://cloud.hermesflux.com/auth/challenge', siteKey: 123 },
  });
  assert.deepEqual(parseOtpChallengeError(crossBundleChal), {
    reason: 'IP_HIGH_FREQ',
    challengeUrl: 'https://cloud.hermesflux.com/auth/challenge',
    siteKey: '',
    isRetryAfterFailure: false,
  });

  const crossBundleMissingFields = Object.assign(new Error('cb2'), { name: 'RelayAccountError' });
  assert.equal(parseOtpChallengeError(crossBundleMissingFields), null);
  const crossBundleBadTypes = Object.assign(new Error('cb3'), {
    name: 'RelayAccountError',
    status: '403',
    code: 403,
  });
  assert.equal(parseOtpChallengeError(crossBundleBadTypes), null);
  const crossBundleArrayDetails = Object.assign(new Error('cb4'), {
    name: 'RelayAccountError',
    status: 429,
    code: 'OTP_RATE_LIMITED',
    details: [],
  });
  assert.equal(parseOtpRateLimitRetryAfter(crossBundleArrayDetails), null);
  const crossBundleRl = Object.assign(new Error('cb5'), {
    name: 'RelayAccountError',
    status: 429,
    code: 'OTP_RATE_LIMITED',
    details: { retryAfterSec: 18 },
  });
  assert.equal(parseOtpRateLimitRetryAfter(crossBundleRl), 18);

  // buildOtpChallengeUrl enforces same-origin & safe scheme
  assert.equal(
    buildOtpChallengeUrl('https://cloud.hermesflux.com', '/auth/challenge', 'desktop'),
    'https://cloud.hermesflux.com/auth/challenge?mode=desktop',
  );
  assert.equal(
    buildOtpChallengeUrl('http://127.0.0.1:18787', '', 'mobile'),
    'http://127.0.0.1:18787/auth/challenge?mode=mobile',
  );
  assert.equal(
    buildOtpChallengeUrl('http://localhost:18787', '/auth/challenge?foo=bar', 'desktop'),
    'http://localhost:18787/auth/challenge?foo=bar&mode=desktop',
  );
  assert.equal(
    buildOtpChallengeUrl('http://[::1]:18787', '/auth/challenge', 'mobile'),
    'http://[::1]:18787/auth/challenge?mode=mobile',
  );
  assert.equal(
    buildOtpChallengeUrl('https://cloud.hermesflux.com', '/auth/challenge', 'desktop', 'ja-JP'),
    'https://cloud.hermesflux.com/auth/challenge?mode=desktop&lang=ja-JP',
  );
  assert.equal(
    buildOtpChallengeUrl('https://cloud.hermesflux.com', '/auth/challenge?lang=fr-FR', 'mobile', 'ja-JP'),
    'https://cloud.hermesflux.com/auth/challenge?lang=fr-FR&mode=mobile',
  );
  assert.throws(
    () => buildOtpChallengeUrl('https://cloud.hermesflux.com', 'https://evil.example/auth/challenge', 'desktop'),
    /cross-origin/,
  );
  assert.throws(
    () => buildOtpChallengeUrl('https://cloud.hermesflux.com', 'javascript:alert(1)', 'desktop'),
    /cross-origin|Unsafe OTP challenge URL scheme/,
  );
  assert.throws(
    () => buildOtpChallengeUrl('http://192.168.1.10:18787', '/auth/challenge', 'desktop'),
    /Unsafe OTP challenge URL scheme/,
  );

  // parseOtpRateLimitRetryAfter edge values & rounding
  assert.equal(
    parseOtpRateLimitRetryAfter(new RelayAccountError('rl', 429, 'OTP_RATE_LIMITED', { retryAfterSec: 0 })),
    null,
  );
  assert.equal(
    parseOtpRateLimitRetryAfter(new RelayAccountError('rl', 429, 'OTP_RATE_LIMITED', { retryAfterSec: -5 })),
    null,
  );
  assert.equal(
    parseOtpRateLimitRetryAfter(new RelayAccountError('rl', 429, 'OTP_RATE_LIMITED', { retryAfterSec: Number.NaN })),
    null,
  );
  assert.equal(
    parseOtpRateLimitRetryAfter(new RelayAccountError('rl', 429, 'OTP_RATE_LIMITED', { retryAfterSec: 41.2 })),
    42,
  );

  // parseOtpChallengeCallbackUrl & whitespace-only requestOtp optional fields
  assert.equal(parseOtpChallengeCallbackUrl('hermesflux-challenge://ok?token=ts_123', 'desktop'), 'ts_123');
  assert.equal(parseOtpChallengeCallbackUrl('hermesflux-challenge://ok?token=a%2Bb%3Dc', 'desktop'), 'a+b=c');
  assert.equal(parseOtpChallengeCallbackUrl('hermesflux-challenge://ok?token=', 'desktop'), null);
  assert.equal(parseOtpChallengeCallbackUrl('https://cloud.hermesflux.com/ok?token=x', 'desktop'), null);
  assert.equal(parseOtpChallengeCallbackUrl('hermesflux://auth/callback?challenge_token=mob_456', 'mobile'), 'mob_456');
  assert.equal(parseOtpChallengeCallbackUrl('hermesflux://auth/callback?challenge_token=m%2F1%2B2', 'mobile'), 'm/1+2');
  assert.equal(parseOtpChallengeCallbackUrl('hermesflux://auth/callback?code=c_1', 'mobile'), null);
  assert.equal(parseOtpChallengeCallbackUrl('not-a-url', 'mobile'), null);
  assert.equal(parseOtpChallengeCallbackUrl('', 'desktop'), null);

  await client.requestOtp({ email: 'ws@example.com', turnstileToken: '   ', platform: '   ', appVersion: '   ', locale: '   ' });
  assert.deepEqual(seen[seen.length - 1].body, { email: 'ws@example.com' });
  assert.equal(seen[seen.length - 1].headers['accept-language'], undefined);

  await client.requestOtp({ email: 'loc@example.com', locale: '  en-US  ' });
  assert.deepEqual(seen[seen.length - 1].body, { email: 'loc@example.com', locale: 'en-US' });
  assert.equal(seen[seen.length - 1].headers['accept-language'], 'en-US');
});
