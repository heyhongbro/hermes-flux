/**
 * Mobile authenticateGateway 状态版本诚实回退与登录后 /api/status 补拉兼容性测试
 * (packages/mobile/__tests__/unit/gateway-status-auth-compat.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { aggregateMultiGatewaySnapshots } from '@hermes-flux/core';
import {
  createCapacitorPlatformBridge,
  createMobileOriginCookieGuard,
  mergeAbortSignals,
  normalizeCookieOrigin,
  TAINTED_ORIGINS_STORAGE_KEY,
} from '../../dist/capacitor-bridge.mjs';

const V100_UNAUTH_9_KEYS = {
  version: '1.0.0',
  release_date: '2026-11-20',
  gateway_running: true,
  gateway_state: 'running',
  overall: 'healthy',
  components: {},
  auth_required: true,
  auth_providers: ['basic'],
  bound_host: '0.0.0.0',
};

const V107_UNAUTH_11_KEYS = {
  ...V100_UNAUTH_9_KEYS,
  version: '1.0.7',
  auth_flows: ['password'],
  peer_access: false,
};

const V112_UNAUTH_12_KEYS = {
  ...V107_UNAUTH_11_KEYS,
  version: '1.1.2',
  auth_provider_issuers: {},
};

test('Mobile authenticateGateway never fabricates 0.22.5 when /api/status omits version', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        return new Response(JSON.stringify({ auth_required: true }), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200 });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'mob-nover-tk' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const res = await bridge.authenticateGateway({
      url: 'https://mob-nover.example',
      username: 'u',
      password: 'p',
    });
    assert.equal(res.ok, true);
    assert.equal(res.ticket, 'mob-nover-tk');
    assert.equal(res.version, undefined);
    assert.equal(res.rawVersion, null);
    assert.equal(res.versionSource, 'fallback');
    assert.doesNotMatch(res.message, /0\.22\.5/);

    // Missing username or password fails closed with authError before login dispatch
    const noUser = await bridge.authenticateGateway({ url: 'https://mob-nover.example', username: '', password: 'p' });
    assert.equal(noUser.ok, false);
    assert.equal(noUser.authError, true);
    const noPass = await bridge.authenticateGateway({ url: 'https://mob-nover.example', username: 'u', password: '' });
    assert.equal(noPass.ok, false);
    assert.equal(noPass.authError, true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Mobile authenticateGateway refreshes authenticated /api/status after gated login across v0.22.5, v1.0.7, and v1.1.2 without breaking probeOnly or clone-collision isolation', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'ios',
      isPluginAvailable: () => false,
    });

    // 1. v1.1.2 12-key unauthenticated pre-login -> authenticated refresh populates install_id + verified fields
    let loggedIn = false;
    const statusCalls = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        statusCalls.push({ url: u, headers: init?.headers, signal: init?.signal });
        if (loggedIn) {
          return new Response(
            JSON.stringify({
              ...V112_UNAUTH_12_KEYS,
              install_id: 'mob-inst-v112',
              fs_rename: true,
              config_unset: ['model'],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify(V112_UNAUTH_12_KEYS), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        loggedIn = true;
        return new Response('', { status: 200 });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'mob-tk-112' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const probe = await bridge.authenticateGateway({ url: 'https://mob-112.example', probeOnly: true });
    assert.equal(probe.ok, true);
    assert.equal(probe.version, '1.1.2');
    assert.equal(probe.rawVersion, '1.1.2');
    assert.equal(probe.versionSource, 'status');
    assert.equal(probe.installId, undefined);
    assert.equal(statusCalls.length, 1);

    statusCalls.length = 0;
    loggedIn = false;
    const auth112 = await bridge.authenticateGateway({
      url: 'https://mob-112.example',
      username: 'u',
      password: 'p',
    });
    assert.equal(auth112.ok, true);
    assert.equal(auth112.ticket, 'mob-tk-112');
    assert.equal(auth112.version, '1.1.2');
    assert.equal(auth112.rawVersion, '1.1.2');
    assert.equal(auth112.versionSource, 'status');
    assert.equal(auth112.installId, 'mob-inst-v112');
    assert.deepEqual(auth112.statusMetadata, {
      fsRename: true,
      configUnset: ['model'],
    });
    assert.equal(statusCalls.length, 2);
    assert.equal(statusCalls[1].headers?.Accept, 'application/json');
    assert.equal(statusCalls[1].headers?.Origin, 'https://mob-112.example');
    assert.ok(statusCalls[1].signal instanceof AbortSignal);

    // 2. v1.0.7 11-key payload + refresh failure (HTTP 503) does NOT invalidate login
    let hit107 = 0;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        hit107 += 1;
        if (hit107 === 2) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(JSON.stringify(V107_UNAUTH_11_KEYS), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200 });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        return new Response(JSON.stringify({ ticket: 'mob-tk-107' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    const auth107 = await bridge.authenticateGateway({
      url: 'https://mob-107.example',
      username: 'u',
      password: 'p',
    });
    assert.equal(auth107.ok, true);
    assert.equal(auth107.ticket, 'mob-tk-107');
    assert.equal(auth107.version, '1.0.7');
    assert.equal(auth107.versionSource, 'status');
    assert.equal(auth107.installId, undefined);

    // 3. v0.22.5 direct no-auth payload returns versionSource: 'status' and installId without extra refresh
    let hit0225 = 0;
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/api/status')) {
        hit0225 += 1;
        return new Response(
          JSON.stringify({ auth_required: false, version: '0.22.5', install_id: 'mob-0225' }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected ${url}`);
    };
    const direct0225 = await bridge.authenticateGateway({ url: 'https://mob-0225.example' });
    assert.equal(direct0225.ok, true);
    assert.equal(direct0225.version, '0.22.5');
    assert.equal(direct0225.rawVersion, '0.22.5');
    assert.equal(direct0225.versionSource, 'status');
    assert.equal(direct0225.installId, 'mob-0225');
    assert.equal(hit0225, 1);

    // 4. MultiGatewayAggregator preserves clone-collision isolation with post-login installId
    const agg = aggregateMultiGatewaySnapshots([
      {
        gatewayId: 'mob-a',
        name: 'Host A',
        url: 'https://a.example',
        installId: auth112.installId,
        fingerprint: 'fp-1',
        connected: true,
        profiles: [{ name: 'default', displayName: 'A', timestamp: 10 }],
        sessions: [],
        groups: [],
      },
      {
        gatewayId: 'mob-b',
        name: 'Host B',
        url: 'https://b.example',
        installId: auth112.installId,
        fingerprint: 'fp-2',
        connected: true,
        profiles: [{ name: 'default', displayName: 'B', timestamp: 20 }],
        sessions: [],
        groups: [],
      },
    ]);
    assert.equal(agg.effectiveGatewayCount, 2);
    assert.equal(agg.collisions[0].kind, 'clone-collision');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Mobile Capacitor httpProxy single-encodes DELETE /api/learning/node raw object body (with and without profile)', async () => {
  const fetchCalls = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });

    await bridge.httpProxy({
      baseUrl: 'http://127.0.0.1:8642',
      path: '/api/learning/node',
      method: 'DELETE',
      params: { profile: 'researcher', id: 'memory:m-9' },
      body: { id: 'memory:m-9', profile: 'researcher' },
    });
    assert.equal(fetchCalls[0].init.method, 'DELETE');
    assert.equal(fetchCalls[0].init.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { id: 'memory:m-9', profile: 'researcher' });

    await bridge.httpProxy({
      baseUrl: 'http://127.0.0.1:8642',
      path: '/api/learning/node',
      method: 'DELETE',
      params: { id: 'skill:s-3' },
      body: { id: 'skill:s-3' },
    });
    assert.equal(fetchCalls[1].init.method, 'DELETE');
    assert.equal(fetchCalls[1].init.headers['Content-Type'], 'application/json');
    const parsedNoProfile = JSON.parse(fetchCalls[1].init.body);
    assert.deepEqual(parsedNoProfile, { id: 'skill:s-3' });
    assert.equal('profile' in parsedNoProfile, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

function createStalledPartialJsonResponse(signal, callbacks) {
  const encoder = new TextEncoder();
  let sentPrefix = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (!sentPrefix) {
        sentPrefix = true;
        controller.enqueue(encoder.encode('{"install_id":'));
        return;
      }
      callbacks.onBodyStalled();
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            callbacks.onAbort();
            controller.error(new Error('mobile refresh aborted'));
          },
          { once: true },
        );
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

test('Mobile authenticateGateway settles on refresh deadline when post-login /api/status body stalls (partial JSON)', async (t) => {
  const prevFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });

    let statusCalls = 0;
    let ticketCalls = 0;
    let secondStatusAborted = false;
    let secondStatusBodyStalled = null;
    const secondStatusReady = new Promise((resolve) => {
      secondStatusBodyStalled = resolve;
    });

    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        statusCalls += 1;
        if (statusCalls === 1) {
          return new Response(JSON.stringify(V112_UNAUTH_12_KEYS), { status: 200 });
        }
        return createStalledPartialJsonResponse(init?.signal, {
          onBodyStalled: () => secondStatusBodyStalled(),
          onAbort: () => {
            secondStatusAborted = true;
          },
        });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response('', { status: 200 });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        ticketCalls += 1;
        return new Response(JSON.stringify({ ticket: 'tk-stalled-mob' }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    const pendingAuth = bridge.authenticateGateway({
      url: 'https://mob-stall.example',
      username: 'u',
      password: 'p',
      timeoutMs: 2_500,
    });
    await secondStatusReady;
    await Promise.resolve();
    await Promise.resolve();
    t.mock.timers.tick(2_500);

    const outcome = await Promise.race([
      pendingAuth.then((value) => ({ settled: true, value })),
      new Promise((resolve) => setImmediate(() => resolve({ settled: false, value: null }))),
    ]);
    assert.equal(outcome.settled, true, 'mobile login must settle on refresh deadline even when body stalls');
    assert.equal(secondStatusAborted, true, 'mobile post-login /api/status signal must be aborted on deadline');
    assert.equal(ticketCalls, 1, 'must not mint an extra ws-ticket');
    assert.equal(outcome.value.ok, true);
    assert.equal(outcome.value.ticket, 'tk-stalled-mob');
    assert.equal(outcome.value.installId, undefined);
    assert.equal(outcome.value.version, '1.1.2');
    assert.equal(outcome.value.versionSource, 'status');
  } finally {
    t.mock.timers.reset();
    globalThis.fetch = prevFetch;
  }
});

test('Mobile authenticateGateway surfaces login 403 originRejected & non-ok failures, and httpProxy applies allowlisted enroll/Origin headers', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
    });

    // 1. POST /auth/password-login verifies method/headers/body/signal and surfaces HTTP 403 originRejected
    const loginReqs = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        loginReqs.push(init);
        return new Response(
          JSON.stringify({ detail: "Cookie-authenticated writes must come from the Webapp's own origin. set webapp.public_url" }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    };
    const originFail = await bridge.authenticateGateway({
      url: 'http://127.0.0.1:18712',
      username: 'u',
      password: 'p',
    });
    assert.equal(originFail.ok, false);
    assert.equal(originFail.authError, true);
    assert.equal(originFail.originRejected, true);
    assert.equal(loginReqs[0].method, 'POST');
    assert.equal(loginReqs[0].headers['Content-Type'], 'application/json');
    assert.equal(loginReqs[0].headers['Origin'], 'http://127.0.0.1:18712');
    assert.deepEqual(JSON.parse(loginReqs[0].body), { username: 'u', password: 'p', provider: 'basic' });
    assert.ok(loginReqs[0].signal instanceof AbortSignal);

    // 1b. POST /api/auth/ws-ticket verifies method/headers/signal and surfaces HTTP 403 originRejected
    const ticketReqs = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        ticketReqs.push(init);
        return new Response(
          JSON.stringify({ detail: 'Forbidden: webapp.public_url mismatch' }),
          { status: 403, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unexpected', { status: 500 });
    };
    const ticketOriginFail = await bridge.authenticateGateway({
      url: 'http://127.0.0.1:18713',
      username: 'u',
      password: 'p',
    });
    assert.equal(ticketOriginFail.ok, false);
    assert.equal(ticketOriginFail.authError, true);
    assert.equal(ticketOriginFail.originRejected, true);
    assert.equal(ticketReqs[0].method, 'POST');
    assert.equal(ticketReqs[0].headers['Origin'], 'http://127.0.0.1:18713');
    assert.ok(ticketReqs[0].signal instanceof AbortSignal);

    // 1c. Stalled 403 bodies on both login and ws-ticket settle at caller timeoutMs (forwarding signal/timeoutMs)
    for (const [idx, stallStep] of ['login', 'ticket'].entries()) {
      let abortedOnStall = false;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), { status: 200 });
        }
        if (u.endsWith('/auth/password-login') && stallStep === 'ticket') {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        return {
          ok: false,
          status: 403,
          body: {
            getReader() {
              return {
                read() {
                  return new Promise(() => {});
                },
                async cancel() {
                  abortedOnStall = true;
                },
                releaseLock() {},
              };
            },
          },
        };
      };
      const start = performance.now();
      const stallRes = await bridge.authenticateGateway({
        url: `http://127.0.0.1:${18714 + idx}`,
        username: 'u',
        password: 'p',
        timeoutMs: 60,
      });
      const elapsed = performance.now() - start;
      assert.equal(stallRes.ok, false);
      assert.notEqual(stallRes.originRejected, true);
      assert.equal(abortedOnStall, true, `${stallStep}: stalled 403 stream must be cancelled`);
      assert.ok(elapsed < 1_000, `${stallStep}: stalled 403 must honor 60ms timeoutMs, took ${elapsed.toFixed(0)}ms`);
    }

    // 1c. Stalled HTTP 200 login body cancels stream within timeoutMs and does NOT mint ticket
    {
      let loginCancelled = false;
      let ticketCalled = false;
      globalThis.fetch = async (url, init) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (u.endsWith('/auth/password-login')) {
          assert.ok(init?.signal instanceof AbortSignal);
          return {
            ok: true,
            status: 200,
            body: {
              getReader() {
                let first = true;
                return {
                  async read() {
                    if (first) {
                      first = false;
                      return { done: false, value: new TextEncoder().encode('{"ok":') };
                    }
                    return new Promise(() => {});
                  },
                  async cancel() {
                    loginCancelled = true;
                  },
                  releaseLock() {},
                };
              },
            },
          };
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          ticketCalled = true;
          return new Response(JSON.stringify({ ticket: 'tk-never' }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      };
      const start = performance.now();
      const loginStallRes = await bridge.authenticateGateway({
        url: 'http://127.0.0.1:18716',
        username: 'u',
        password: 'p',
        timeoutMs: 60,
      });
      const elapsed = performance.now() - start;
      assert.equal(loginStallRes.ok, false);
      assert.equal(loginCancelled, true, 'stalled 200 login stream must be cancelled');
      assert.equal(ticketCalled, false, 'stalled 200 login must NOT call ws-ticket');
      assert.ok(elapsed < 1_000, `stalled 200 login must honor 60ms timeoutMs, took ${elapsed.toFixed(0)}ms`);
    }

    // 1d. Truncated JSON HTTP 200 login body fails closed without minting ticket
    {
      let ticketCalled = false;
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/api/status')) {
          return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (u.endsWith('/auth/password-login')) {
          return new Response('{"ok":', {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (u.endsWith('/api/auth/ws-ticket')) {
          ticketCalled = true;
          return new Response(JSON.stringify({ ticket: 'tk-never' }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      };
      const truncRes = await bridge.authenticateGateway({
        url: 'http://127.0.0.1:18717',
        username: 'u',
        password: 'p',
        timeoutMs: 500,
      });
      assert.equal(truncRes.ok, false);
      assert.equal(ticketCalled, false, 'truncated JSON 200 login must NOT call ws-ticket');
    }

    // 2. httpProxy forwards allowlisted X-Hermes-Flux-Enroll and validated Origin on /api/auth/ws-ticket
    const captured = [];
    globalThis.fetch = async (url, init) => {
      captured.push({ url: String(url), headers: init?.headers ?? {} });
      return new Response(JSON.stringify({ ticket: 'tk-hdr' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    await bridge.httpProxy({
      baseUrl: 'http://127.0.0.1.nip.io:18712',
      path: '/api/auth/ws-ticket',
      method: 'POST',
      noRetry: true,
      headers: {
        'X-Hermes-Flux-Enroll': '1',
        Origin: 'http://invalid-origin.example',
      },
    });
    assert.equal(captured.length, 1);
    assert.equal(captured[0].headers['X-Hermes-Flux-Enroll'], '1');
    assert.equal(captured[0].headers['Origin'], 'http://invalid-origin.example');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('Mobile direct cookie guard invokes native CapacitorCookies.clearCookies, degrades safely on plugin error, handles invalid origins, and clears on login throw', async () => {
  const prevFetch = globalThis.fetch;
  try {
    const clearedUrls = [];
    let shouldThrowClear = false;
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: {
        async clearCookies(opts) {
          clearedUrls.push(opts?.url ?? null);
          if (shouldThrowClear) throw new Error('native cookie store busy');
        },
      },
    });

    // Invalid and non-HTTP URLs return false without invoking native clearCookies
    assert.equal(await bridge.clearGatewayCookie('not-a-valid-url'), false);
    assert.equal(await bridge.clearGatewayCookie('ftp://gw.example/path'), false);
    assert.deepEqual(clearedUrls, []);

    // Explicit clearGatewayCookie on direct origin invokes native clearCookies and clears taint cleanly
    assert.equal(await bridge.clearGatewayCookie('HTTPS://Direct-GW.Example:8443/api/sessions'), true);
    assert.deepEqual(clearedUrls, ['https://direct-gw.example:8443']);

    const seenCredentials = [];
    globalThis.fetch = async (url, init) => {
      seenCredentials.push({ url: String(url), credentials: init?.credentials });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    await bridge.httpProxy({ baseUrl: 'https://direct-gw.example:8443', path: '/api/sessions', method: 'GET' });
    assert.equal(seenCredentials.length, 1);

    // Login network throw when native clearCookies also fails keeps origin blocked (fail closed without calling native fetch)
    shouldThrowClear = true;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (u.endsWith('/auth/password-login')) {
        throw new Error('connection reset during login');
      }
      seenCredentials.push({ url: u, credentials: init?.credentials });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const thrownRes = await bridge.authenticateGateway({
      url: 'https://throw-gw.example',
      username: 'u',
      password: 'p',
    });
    assert.equal(thrownRes.ok, false);
    assert.equal(clearedUrls.includes('https://throw-gw.example'), true);
    const fetchesBeforeBlocked = seenCredentials.length;
    await assert.rejects(
      () => bridge.httpProxy({ baseUrl: 'https://throw-gw.example', path: '/api/sessions', method: 'GET' }),
      /cookie cleanup is pending or unconfirmed/i,
    );
    assert.equal(seenCredentials.length, fetchesBeforeBlocked, 'blocked native origin must NOT invoke fetch');
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('mobileOriginCookieGuard covers all storage, signal merge, supersede, retry, and cleanup branches', async () => {
  // 1. normalizeCookieOrigin empty / ws / wss / invalid
  assert.equal(normalizeCookieOrigin(''), null);
  assert.equal(normalizeCookieOrigin('   '), null);
  assert.equal(normalizeCookieOrigin('WS://Example.COM:8080/api/ws'), 'http://example.com:8080');
  assert.equal(normalizeCookieOrigin('WSS://Example.COM:8443/api/ws'), 'https://example.com:8443');

  // 2. mergeAbortSignals pre-aborted a, pre-aborted b, and live abort forwarding
  {
    const a = new AbortController();
    const b = new AbortController();
    a.abort('reason-a');
    const m1 = mergeAbortSignals(a.signal, b.signal);
    assert.equal(m1.signal.aborted, true);
    m1.cleanup();

    const c = new AbortController();
    const d = new AbortController();
    d.abort('reason-d');
    const m2 = mergeAbortSignals(c.signal, d.signal);
    assert.equal(m2.signal.aborted, true);
    m2.cleanup();

    const e = new AbortController();
    const f = new AbortController();
    const m3 = mergeAbortSignals(e.signal, f.signal);
    e.abort('live-e');
    assert.equal(m3.signal.aborted, true);
    m3.cleanup();
  }

  // 3. Storage hydration edge cases (corrupt JSON, non-array, mixed entries, throwing setItem, window.localStorage)
  {
    const corruptGuard = createMobileOriginCookieGuard({
      storage: { getItem: () => '{bad-json', setItem: () => { throw new Error('quota'); } },
    });
    assert.equal(corruptGuard.isTainted('https://x.example'), false);
    assert.equal(await corruptGuard.clearOrigin('https://x.example', { timeoutMs: 25 }), true);
    assert.equal(corruptGuard.isTainted('https://x.example'), true);

    const nonArrayGuard = createMobileOriginCookieGuard({
      storage: { getItem: () => '{"not":"array"}', setItem: () => {} },
    });
    assert.equal(nonArrayGuard.isTainted('https://x.example'), false);

    const mixedGuard = createMobileOriginCookieGuard({
      storage: {
        getItem: () => JSON.stringify([42, 'ftp://bad.example', 'ws://hydrated.example:9000/ws']),
        setItem: () => {},
      },
    });
    assert.equal(mixedGuard.isTainted('http://hydrated.example:9000'), true);
    assert.equal(await mixedGuard.prepareRetryOrigin('not-a-url', 50), false);
    assert.equal(await mixedGuard.prepareRetryOrigin('http://clean.example', 50), true);
    assert.equal(await mixedGuard.prepareRetryOrigin('http://hydrated.example:9000', 50), false);

    // Exercise resolveDefaultStorage window.localStorage and getter-throw catch paths
    const prevWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
    try {
      const mem = new Map([[TAINTED_ORIGINS_STORAGE_KEY, JSON.stringify(['https://win.example'])]]);
      Object.defineProperty(globalThis, 'window', {
        value: { localStorage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) } },
        configurable: true,
        writable: true,
      });
      const winGuard = createMobileOriginCookieGuard();
      assert.equal(winGuard.isTainted('https://win.example'), true);

      Object.defineProperty(globalThis, 'window', {
        get() { throw new Error('sandbox denied'); },
        configurable: true,
      });
      const deniedGuard = createMobileOriginCookieGuard();
      assert.equal(deniedGuard.isTainted('https://win.example'), false);
    } finally {
      if (prevWindowDesc) Object.defineProperty(globalThis, 'window', prevWindowDesc);
      else delete globalThis.window;
    }
  }

  // 4. runLoginAttempt invalid origin, clearOrigin aborting active attempt, superseded cleanup & uncommitted finally
  {
    const nativeGuard = createMobileOriginCookieGuard({
      hasNativeCookieCleaner: true,
      clearNativeCookies: async () => {},
      defaultClearTimeoutMs: 0,
    });
    const badOrigin = await nativeGuard.runLoginAttempt(
      'ftp://bad.example',
      50,
      async () => 'ok',
      (reason) => `blocked:${reason}`,
    );
    assert.match(badOrigin, /^blocked:/);

    // Uncommitted executor without explicit cleanupFailedLogin triggers finally taint
    await nativeGuard.runLoginAttempt(
      'https://uncommitted.example',
      50,
      async () => 'done-without-commit',
      () => 'blocked',
    );
    assert.equal(nativeGuard.isTainted('https://uncommitted.example'), true);

    // Active login interrupted by clearOrigin: signal aborts, commitLogin & cleanupFailedLogin return false
    let releaseExec = () => {};
    let notifyEntered = () => {};
    const entered = new Promise((r) => { notifyEntered = r; });
    const inFlight = nativeGuard.runLoginAttempt(
      'https://superseded.example',
      500,
      async (ctx) => {
        notifyEntered();
        await new Promise((r) => { releaseExec = r; });
        const committed = ctx.commitLogin();
        const cleaned = await ctx.cleanupFailedLogin(50);
        return { aborted: ctx.signal.aborted, committed, cleaned };
      },
      () => ({ aborted: false, committed: false, cleaned: false }),
    );
    await entered;
    assert.equal(nativeGuard.isPending('https://superseded.example'), true);
    assert.equal(await nativeGuard.clearOrigin('https://superseded.example', { timeoutMs: 50 }), true);
    releaseExec();
    const res = await inFlight;
    assert.deepEqual(res, { aborted: true, committed: false, cleaned: false });
  }

  // 5. executeDirectGatewayLogin superseded during login body & during ws-ticket
  const prevFetch = globalThis.fetch;
  try {
    let releaseTicket = () => {};
    let notifyTicketStarted = () => {};
    const ticketStarted = new Promise((r) => { notifyTicketStarted = r; });
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: () => false,
      cookies: { async clearCookies() {} },
    });
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/api/status')) {
        return new Response(JSON.stringify({ auth_required: true, version: '1.1.2' }), { status: 200 });
      }
      if (u.endsWith('/auth/password-login')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (u.endsWith('/api/auth/ws-ticket')) {
        notifyTicketStarted();
        await new Promise((r) => { releaseTicket = r; });
        return new Response(JSON.stringify({ ticket: 'tk-stale' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('not found', { status: 404 });
    };
    const pendingAuth = bridge.authenticateGateway({ url: 'https://ticket-race.example', username: 'u', password: 'p' });
    await ticketStarted;
    await bridge.clearGatewayCookie('https://ticket-race.example');
    releaseTicket();
    const raced = await pendingAuth;
    assert.equal(raced.ok, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
