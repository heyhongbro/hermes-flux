/**
 * Mobile authenticateGateway 状态版本诚实回退与登录后 /api/status 补拉兼容性测试
 * (packages/mobile/__tests__/unit/gateway-status-auth-compat.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { aggregateMultiGatewaySnapshots } from '@hermes-flux/core';
import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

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
      url: 'http://127.0.0.1:18712',
      username: 'u',
      password: 'p',
    });
    assert.equal(ticketOriginFail.ok, false);
    assert.equal(ticketOriginFail.authError, true);
    assert.equal(ticketOriginFail.originRejected, true);
    assert.equal(ticketReqs[0].method, 'POST');
    assert.equal(ticketReqs[0].headers['Origin'], 'http://127.0.0.1:18712');
    assert.ok(ticketReqs[0].signal instanceof AbortSignal);

    // 1c. Stalled 403 bodies on both login and ws-ticket settle at caller timeoutMs (forwarding signal/timeoutMs)
    for (const stallStep of ['login', 'ticket']) {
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
        url: 'http://127.0.0.1:18712',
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
        url: 'http://127.0.0.1:18712',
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
        url: 'http://127.0.0.1:18712',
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

    // Explicit clearGatewayCookie on direct origin invokes native clearCookies and taints subsequent httpProxy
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
    assert.equal(seenCredentials[0].credentials, 'omit');

    // Login network throw after native clearCookies error still taints origin safely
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
    await bridge.httpProxy({ baseUrl: 'https://throw-gw.example', path: '/api/sessions', method: 'GET' });
    assert.equal(seenCredentials[seenCredentials.length - 1].credentials, 'omit');
  } finally {
    globalThis.fetch = prevFetch;
  }
});
