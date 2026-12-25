import assert from 'node:assert/strict';
import test from 'node:test';
import { createRelayAccountClient } from '@hermes-flux/core';
import { createElectronOtpChallengeSolver } from '../../dist/main/otpChallengeWindow.mjs';
import { createDesktopRelayAccountService } from '../../dist/main/relayAccountService.mjs';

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

function createFakeChallengeWindow(onLoadUrl) {
  const navHandlers = new Map();
  const winHandlers = new Map();
  let destroyed = false;
  let closedCalls = 0;

  return {
    get closedCalls() {
      return closedCalls;
    },
    emitNav(eventName, url) {
      let prevented = false;
      const ev = {
        preventDefault() {
          prevented = true;
        },
      };
      for (const fn of navHandlers.get(eventName) ?? []) {
        fn(ev, url);
      }
      return prevented;
    },
    emitClosed() {
      destroyed = true;
      for (const fn of winHandlers.get('closed') ?? []) {
        fn();
      }
    },
    win: {
      webContents: {
        on(event, listener) {
          const list = navHandlers.get(event) ?? [];
          list.push(listener);
          navHandlers.set(event, list);
        },
      },
      loadURL(url) {
        onLoadUrl?.(url);
      },
      close() {
        closedCalls += 1;
        destroyed = true;
      },
      isDestroyed() {
        return destroyed;
      },
      on(event, listener) {
        const list = winHandlers.get(event) ?? [];
        list.push(listener);
        winHandlers.set(event, list);
      },
    },
  };
}

test('TC-SW-P0-06: createElectronOtpChallengeSolver handles will-redirect token, unsafe scheme block, closed cancel, timeout, and single-flight', async () => {
  let activeFake = null;
  let loadedUrl = '';
  let scheduledTimeoutCb = null;
  let clearedTimeout = false;

  const solver = createElectronOtpChallengeSolver({
    getParentWindow: () => null,
    createWindow: () => {
      activeFake = createFakeChallengeWindow((url) => {
        loadedUrl = url;
      });
      return activeFake.win;
    },
    timeoutMs: 120_000,
    scheduleTimeout: (cb) => {
      scheduledTimeoutCb = cb;
      return 't_1';
    },
    clearScheduledTimeout: () => {
      clearedTimeout = true;
    },
  });

  // 1. Solves via will-redirect, blocks non-http schemes, cleans timer & closes window
  const p1 = solver({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'EMAIL_RESEND',
    locale: 'ja-JP',
  });
  assert.equal(loadedUrl, 'https://cloud.hermesflux.com/auth/challenge?mode=desktop&lang=ja-JP');
  assert.equal(activeFake.emitNav('will-navigate', 'https://challenges.cloudflare.com/turnstile'), false);
  assert.equal(activeFake.emitNav('will-navigate', 'file:///etc/passwd'), true);
  assert.equal(activeFake.emitNav('will-redirect', 'hermesflux-challenge://ok?token=desk_tok_1'), true);
  assert.equal(await p1, 'desk_tok_1');
  assert.equal(activeFake.closedCalls, 1);
  assert.equal(clearedTimeout, true);

  // 1b. Also captures token via will-navigate (used by window.location.href in challengeUi)
  const navSolver = createElectronOtpChallengeSolver({
    getParentWindow: () => null,
    createWindow: () => {
      activeFake = createFakeChallengeWindow((url) => {
        loadedUrl = url;
      });
      return activeFake.win;
    },
    timeoutMs: 0,
  });
  const pNav = navSolver({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'EMAIL_RESEND',
  });
  assert.equal(activeFake.emitNav('will-navigate', 'hermesflux-challenge://ok?token=desk_nav_tok'), true);
  assert.equal(await pNav, 'desk_nav_tok');
  assert.equal(activeFake.closedCalls, 1);

  // 2. User closes window manually -> resolves null
  const p2 = solver({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'IP_HIGH_FREQ',
  });
  activeFake.emitClosed();
  assert.equal(await p2, null);

  // 3. Timeout closes window and resolves null (zero real setTimeout sleep)
  const p3 = solver({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'GLOBAL_SHIELD',
  });
  const timedFake = activeFake;
  scheduledTimeoutCb();
  assert.equal(await p3, null);
  assert.equal(timedFake.closedCalls, 1);

  // 4. Rejects cross-origin challenge URL before opening window
  await assert.rejects(
    () =>
      solver({
        controlPlaneUrl: 'https://cloud.hermesflux.com',
        challengeUrl: 'https://attacker.example/auth/challenge',
        siteKey: '0x4AAA',
        reason: 'EMAIL_RESEND',
      }),
    /cross-origin/,
  );

  // 5. Overlapping call closes previous window even if close throws, invalid URL nav blocked, loadURL reject & sync throw
  let closeThrows = true;
  const multiSolver = createElectronOtpChallengeSolver({
    createWindow: () => {
      activeFake = createFakeChallengeWindow((url) => {
        loadedUrl = url;
      });
      const origClose = activeFake.win.close;
      activeFake.win.close = () => {
        origClose();
        if (closeThrows) throw new Error('already closing');
      };
      return activeFake.win;
    },
    timeoutMs: 0,
  });
  const firstOpen = multiSolver({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'EMAIL_RESEND',
  });
  const firstFake = activeFake;
  assert.equal(firstFake.emitNav('will-navigate', 'not a valid url'), true);
  const secondOpen = multiSolver({
    controlPlaneUrl: 'https://cloud.hermesflux.com',
    challengeUrl: '/auth/challenge',
    siteKey: '0x4AAA',
    reason: 'EMAIL_RESEND',
  });
  firstFake.emitClosed();
  firstFake.emitClosed(); // re-entrant closed is no-op
  assert.equal(await firstOpen, null);
  activeFake.emitNav('will-redirect', 'hermesflux-challenge://ok?token=tok_overlap');
  assert.equal(await secondOpen, 'tok_overlap');

  // Sync throw & async reject on loadURL
  closeThrows = false;
  const failLoadSolver = createElectronOtpChallengeSolver({
    createWindow: () => {
      activeFake = createFakeChallengeWindow(() => {
        throw new Error('sync load failure');
      });
      return activeFake.win;
    },
    timeoutMs: 0,
  });
  assert.equal(
    await failLoadSolver({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      challengeUrl: '/auth/challenge',
      siteKey: '0x4AAA',
      reason: 'EMAIL_RESEND',
    }),
    null,
  );
  const rejectLoadSolver = createElectronOtpChallengeSolver({
    createWindow: () => {
      activeFake = createFakeChallengeWindow();
      activeFake.win.loadURL = () => Promise.reject(new Error('async load fail'));
      return activeFake.win;
    },
    timeoutMs: 0,
  });
  assert.equal(
    await rejectLoadSolver({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      challengeUrl: '/auth/challenge',
      siteKey: '0x4AAA',
      reason: 'EMAIL_RESEND',
    }),
    null,
  );
});

test('TC-SW-P0-06: DesktopRelayAccountService.requestOtp solves step-up challenge, enforces retry cap, handles cancel & 429 retryAfterSec', async () => {
  const calls = [];
  let behavior = 'challenge_once';

  const accountClient = createRelayAccountClient({
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push({ url: String(url), body });
      if (behavior === 'challenge_once') {
        if (!body.turnstileToken) {
          return new Response(
            JSON.stringify({
              error: 'CHALLENGE_REQUIRED',
              reason: 'EMAIL_RESEND',
              challengeUrl: '/auth/challenge',
              siteKey: '0x4AAA',
            }),
            { status: 403, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: 'D8P2' }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (behavior === 'always_captcha_fail') {
        return new Response(
          JSON.stringify({ error: 'CAPTCHA_FAILED', siteKey: '0x4AAA' }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ error: 'OTP_RATE_LIMITED', reason: 'COOLDOWN', retryAfterSec: 51 }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      );
    },
  });

  let solveCount = 0;
  let nextToken = 'desk_tok_abc';
  const svc = createDesktopRelayAccountService({
    relayBridge: {
      manager: {
        registerSession: () => ({ connect: async () => {}, disconnect: () => {}, isConnected: () => false }),
        disposeSession: () => true,
        disposeAll: () => {},
      },
      fetchImpl: fetch,
      openRpcSocket: () => ({}),
    },
    getSecretStore: createMemorySecretStore,
    accountClient,
    appVersion: '0.1.4',
    solveOtpChallenge: async () => {
      solveCount += 1;
      return nextToken;
    },
  });

  const okRes = await svc.requestOtp({ email: 'desk@example.com', locale: 'en-US' });
  assert.deepEqual(okRes, { ok: true, expiresInSec: 300, retryAfterSec: 60, requestTag: 'D8P2' });
  assert.equal(solveCount, 1);
  assert.equal(calls[0].body.platform, 'desktop');
  assert.equal(calls[0].body.appVersion, '0.1.4');
  assert.equal(calls[0].body.locale, 'en-US');
  assert.equal(calls[1].body.turnstileToken, 'desk_tok_abc');

  // Cancelled challenge returns CHALLENGE_CANCELLED
  solveCount = 0;
  nextToken = null;
  behavior = 'always_captcha_fail';
  const cancelledRes = await svc.requestOtp({ email: 'desk@example.com' });
  assert.deepEqual(cancelledRes, { ok: false, error: 'CHALLENGE_CANCELLED' });
  assert.equal(solveCount, 1);

  // Max 2 challenge retries enforced (1 initial + 2 challenge retries = 3 HTTP calls)
  const callsBeforeCap = calls.length;
  solveCount = 0;
  nextToken = 'retry_tok';
  behavior = 'always_captcha_fail';
  const cappedRes = await svc.requestOtp({ email: 'desk@example.com' });
  assert.equal(cappedRes.ok, false);
  assert.equal(solveCount, 2);
  assert.equal(calls.length - callsBeforeCap, 3);

  // 429 propagates retryAfterSec
  behavior = 'rate_limit';
  const rlRes = await svc.requestOtp({ email: 'desk@example.com' });
  assert.equal(rlRes.ok, false);
  assert.equal(rlRes.retryAfterSec, 51);

  // Missing solveOtpChallenge or throwing solver surfaces non-ok error cleanly
  const noSolverSvc = createDesktopRelayAccountService({
    relayBridge: {
      manager: {
        registerSession: () => ({ connect: async () => {}, disconnect: () => {}, isConnected: () => false }),
        disposeSession: () => true,
        disposeAll: () => {},
      },
      fetchImpl: fetch,
      openRpcSocket: () => ({}),
    },
    getSecretStore: createMemorySecretStore,
    accountClient: createRelayAccountClient({
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'CHALLENGE_REQUIRED', siteKey: '0x4AAA' }), { status: 403 }),
    }),
  });
  assert.deepEqual(await noSolverSvc.requestOtp({ email: 'desk@example.com' }), {
    ok: false,
    error: 'Relay control plane error (403): CHALLENGE_REQUIRED',
  });

  const throwSolverSvc = createDesktopRelayAccountService({
    relayBridge: {
      manager: {
        registerSession: () => ({ connect: async () => {}, disconnect: () => {}, isConnected: () => false }),
        disposeSession: () => true,
        disposeAll: () => {},
      },
      fetchImpl: fetch,
      openRpcSocket: () => ({}),
    },
    getSecretStore: createMemorySecretStore,
    accountClient: createRelayAccountClient({
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: 'CHALLENGE_REQUIRED', siteKey: '0x4AAA' }), { status: 403 }),
    }),
    solveOtpChallenge: async () => {
      throw new Error('window crashed');
    },
  });
  const crashedRes = await throwSolverSvc.requestOtp({ email: 'desk@example.com' });
  assert.equal(crashedRes.ok, false);
  assert.match(String(crashedRes.error || ''), /window crashed/);
});
