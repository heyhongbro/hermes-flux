/**
 * packages/core/src/gateway/statusSnapshot.ts 单元测试
 * (packages/core/__tests__/gateway/status-snapshot.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildGatewayAuthHttpFailureResult,
  formatGatewayAuthSuccessMessage,
  mergeGatewayStatusSnapshots,
  parseGatewayStatusSnapshot,
  readBoundedResponseText,
  refreshAuthenticatedGatewayStatus,
  runWithDeadline,
  toGatewayAuthStatusFields,
} from '../../dist/index.js';

test('parseGatewayStatusSnapshot covers v0.22.5, v1.0.0/1.0.7/1.1.2 unauthenticated payloads, verified metadata, and missing/malformed inputs', () => {
  // Missing / non-object / array inputs produce honest fallback versionSource
  for (const invalid of [null, undefined, 'string', 42, ['array'], {}]) {
    const parsed = parseGatewayStatusSnapshot(invalid);
    assert.deepEqual(parsed, {
      authRequired: false,
      rawVersion: null,
      versionSource: 'fallback',
    });
    assert.equal(parsed.version, undefined);
    assert.equal(parsed.installId, undefined);
    assert.equal(parsed.statusMetadata, undefined);
  }

  // Whitespace-only version / install_id and non-boolean auth_required
  const blankParsed = parseGatewayStatusSnapshot({
    auth_required: 'true',
    version: '   ',
    install_id: '  ',
    config_unset: 'not-array',
  });
  assert.equal(blankParsed.authRequired, false);
  assert.equal(blankParsed.rawVersion, null);
  assert.equal(blankParsed.versionSource, 'fallback');
  assert.equal(blankParsed.installId, undefined);
  assert.equal(blankParsed.statusMetadata, undefined);

  // v0.22.5 legacy payload
  const v0225 = parseGatewayStatusSnapshot({
    auth_required: true,
    version: ' 0.22.5 ',
    install_id: ' inst-legacy ',
  });
  assert.deepEqual(v0225, {
    authRequired: true,
    version: '0.22.5',
    rawVersion: '0.22.5',
    versionSource: 'status',
    installId: 'inst-legacy',
  });

  // v1.1.2 verified full payload with fs_rename, fs_rename_pending, and config_unset (filters blank/non-string entries)
  const v112Verified = parseGatewayStatusSnapshot({
    auth_required: true,
    version: '1.1.2',
    install_id: 'inst-112',
    fs_rename: false,
    fs_rename_pending: true,
    config_unset: [' model ', '', 123, 'terminal'],
  });
  assert.deepEqual(v112Verified, {
    authRequired: true,
    version: '1.1.2',
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-112',
    statusMetadata: {
      fsRename: false,
      fsRenamePending: true,
      configUnset: ['model', 'terminal'],
    },
  });

  // Managed install empty config_unset: [] is preserved
  const managed = parseGatewayStatusSnapshot({
    auth_required: false,
    version: '1.1.2',
    config_unset: [],
  });
  assert.deepEqual(managed.statusMetadata, { configUnset: [] });
});

test('mergeGatewayStatusSnapshots & toGatewayAuthStatusFields preserve pre-login fields and prefer post-login verified fields', () => {
  const preLogin = parseGatewayStatusSnapshot({
    auth_required: true,
    version: '1.1.2',
    fs_rename: false,
  });
  assert.equal(mergeGatewayStatusSnapshots(preLogin, null), preLogin);

  const postLogin = parseGatewayStatusSnapshot({
    auth_required: false,
    install_id: 'inst-post',
    fs_rename: true,
    config_unset: ['model'],
  });
  const merged = mergeGatewayStatusSnapshots(preLogin, postLogin);
  assert.deepEqual(merged, {
    authRequired: true,
    version: '1.1.2',
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-post',
    statusMetadata: {
      fsRename: true,
      configUnset: ['model'],
    },
  });

  assert.deepEqual(toGatewayAuthStatusFields(merged), {
    authRequired: true,
    version: '1.1.2',
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-post',
    statusMetadata: {
      fsRename: true,
      configUnset: ['model'],
    },
  });

  // Pre-login metadata preserved when post-login has none, and post-login fs_rename_pending overrides
  const preWithFullMeta = parseGatewayStatusSnapshot({
    auth_required: true,
    install_id: 'inst-pre',
    fs_rename: false,
    fs_rename_pending: true,
    config_unset: ['a'],
  });
  const postWithVersionOnly = parseGatewayStatusSnapshot({
    version: '1.1.2',
  });
  const mergedPreMeta = mergeGatewayStatusSnapshots(preWithFullMeta, postWithVersionOnly);
  assert.deepEqual(mergedPreMeta, {
    authRequired: true,
    version: '1.1.2',
    rawVersion: '1.1.2',
    versionSource: 'status',
    installId: 'inst-pre',
    statusMetadata: {
      fsRename: false,
      fsRenamePending: true,
      configUnset: ['a'],
    },
  });

  // Both snapshots lacking version stay honest fallback
  const fallbackOnly = mergeGatewayStatusSnapshots(
    parseGatewayStatusSnapshot({ auth_required: true }),
    parseGatewayStatusSnapshot({ install_id: 'inst-no-ver' }),
  );
  assert.equal(fallbackOnly.version, undefined);
  assert.equal(fallbackOnly.rawVersion, null);
  assert.equal(fallbackOnly.versionSource, 'fallback');
  assert.equal(fallbackOnly.installId, 'inst-no-ver');
  assert.deepEqual(toGatewayAuthStatusFields(fallbackOnly), {
    authRequired: true,
    version: undefined,
    rawVersion: null,
    versionSource: 'fallback',
    installId: 'inst-no-ver',
  });
});

test('formatGatewayAuthSuccessMessage never fabricates 0.22.5 when version is null', () => {
  const withVer = formatGatewayAuthSuccessMessage(18, { rawVersion: '1.1.2' }, 'en');
  assert.equal(withVer, 'Authenticated · 18ms · Gateway v1.1.2');

  const withoutVerEn = formatGatewayAuthSuccessMessage(18, { rawVersion: null }, 'en');
  assert.equal(withoutVerEn, 'Authenticated · 18ms');
  assert.doesNotMatch(withoutVerEn, /0\.22\.5/);

  const withoutVerZh = formatGatewayAuthSuccessMessage(18, { rawVersion: null }, 'zh');
  assert.equal(withoutVerZh, '认证成功 · 延迟 18ms');
  assert.doesNotMatch(withoutVerZh, /0\.22\.5/);
});

test('refreshAuthenticatedGatewayStatus sends cookies/origin, merges verified status, and gracefully degrades on HTTP/JSON/network failures', async () => {
  const preLogin = parseGatewayStatusSnapshot({
    auth_required: true,
    version: '1.1.2',
  });

  // 1. Success path with Cookie header
  const seen = [];
  const refreshed = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin,
    cookies: 'sid=abc',
    fetchStatus: async (url, headers) => {
      seen.push({ url, headers });
      return {
        ok: true,
        json: async () => ({
          version: '1.1.2',
          install_id: 'inst-refreshed',
          fs_rename: true,
          config_unset: ['terminal'],
        }),
      };
    },
  });
  assert.deepEqual(seen, [
    {
      url: 'https://gw.example/api/status',
      headers: {
        Accept: 'application/json',
        Origin: 'https://gw.example',
        Cookie: 'sid=abc',
      },
    },
  ]);
  assert.equal(refreshed.installId, 'inst-refreshed');
  assert.equal(refreshed.statusVerified, true);
  assert.deepEqual(refreshed.statusMetadata, { fsRename: true, configUnset: ['terminal'] });

  // 2. Non-OK response cancels body (even if cancel rejects) and preserves preLogin
  let cancelCalled = false;
  const httpFail = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin,
    fetchStatus: async (_url, headers) => {
      assert.equal('Cookie' in headers, false);
      return {
        ok: false,
        json: async () => ({}),
        body: {
          cancel: async () => {
            cancelCalled = true;
            throw new Error('stream closed');
          },
        },
      };
    },
  });
  assert.equal(cancelCalled, true);
  assert.equal(httpFail, preLogin);

  // 2b. Non-OK response with no body cancels cleanly without throwing
  const httpFailNoBody = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin,
    fetchStatus: async () => ({
      ok: false,
      json: async () => ({}),
    }),
  });
  assert.equal(httpFailNoBody, preLogin);

  // 3. Invalid JSON response preserves preLogin
  const badJson = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin,
    fetchStatus: async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError('Unexpected token');
      },
    }),
  });
  assert.equal(badJson, preLogin);

  // 4. Network error preserves preLogin
  const netErr = await refreshAuthenticatedGatewayStatus({
    baseUrl: 'https://gw.example',
    preLogin,
    fetchStatus: async () => {
      throw new Error('ECONNRESET');
    },
  });
  assert.equal(netErr, preLogin);
});

test('refreshAuthenticatedGatewayStatus enforces end-to-end deadline across stalled body reads and non-settling transports', async (t) => {
  const preLogin = parseGatewayStatusSnapshot({
    auth_required: true,
    version: '1.1.2',
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 1. Stalled partial body: deadline aborts signal, cancels body, and resolves preLogin
    let capturedSignal = null;
    let bodyCanceled = false;
    let entered = null;
    const ready = new Promise((resolve) => {
      entered = resolve;
    });

    const pending = refreshAuthenticatedGatewayStatus({
      baseUrl: 'https://gw.example',
      preLogin,
      timeoutMs: 1_500,
      fetchStatus: async (_url, _headers, signal) => {
        capturedSignal = signal;
        entered();
        return {
          ok: true,
          json: () => new Promise(() => {}),
          body: {
            cancel: async () => {
              bodyCanceled = true;
            },
          },
        };
      },
    });
    await ready;
    await Promise.resolve();
    t.mock.timers.tick(1_500);

    const outcome = await Promise.race([
      pending.then((value) => ({ settled: true, value })),
      new Promise((resolve) => setImmediate(() => resolve({ settled: false, value: null }))),
    ]);
    assert.equal(outcome.settled, true);
    assert.equal(outcome.value, preLogin);
    assert.ok(capturedSignal instanceof AbortSignal);
    assert.equal(capturedSignal.aborted, true);
    assert.equal(bodyCanceled, true);

    // 2. Stalled headers (transport never resolves) still settles on default 5000ms deadline
    let headerSignal = null;
    const pendingHeaders = refreshAuthenticatedGatewayStatus({
      baseUrl: 'https://gw.example',
      preLogin,
      fetchStatus: (_url, _headers, signal) => {
        headerSignal = signal;
        return new Promise(() => {});
      },
    });
    await Promise.resolve();
    t.mock.timers.tick(5_000);
    const headerOutcome = await Promise.race([
      pendingHeaders.then((value) => ({ settled: true, value })),
      new Promise((resolve) => setImmediate(() => resolve({ settled: false, value: null }))),
    ]);
    assert.equal(headerOutcome.settled, true);
    assert.equal(headerOutcome.value, preLogin);
    assert.equal(headerSignal.aborted, true);
  } finally {
    t.mock.timers.reset();
  }
});

test('readBoundedResponseText and runWithDeadline cover maxBytes truncation, pre-aborted signal, text/json/empty fallbacks, and error degrade', async () => {
  // 1. maxBytes truncation cancels reader and returns exact prefix
  let canceledOnCap = false;
  const encoder = new TextEncoder();
  const capped = await readBoundedResponseText(
    {
      status: 403,
      body: {
        getReader() {
          let step = 0;
          return {
            async read() {
              if (step === 0) {
                step += 1;
                return { done: false, value: encoder.encode('0123456789abcdef') };
              }
              return { done: true, value: undefined };
            },
            async cancel() {
              canceledOnCap = true;
            },
            releaseLock() {},
          };
        },
      },
    },
    { maxBytes: 10, timeoutMs: 500 },
  );
  assert.equal(capped, '0123456789');
  assert.equal(canceledOnCap, true);

  // 2. Pre-aborted signal cancels body immediately and returns empty string
  const preAborted = new AbortController();
  preAborted.abort();
  let canceledOnPreAbort = false;
  const emptyAborted = await readBoundedResponseText(
    {
      status: 403,
      body: {
        async cancel() {
          canceledOnPreAbort = true;
        },
      },
    },
    { signal: preAborted.signal },
  );
  assert.equal(emptyAborted, '');
  assert.equal(canceledOnPreAbort, true);

  // 3. text()-only, json()-only, throwing, and empty mock responses
  assert.equal(
    await readBoundedResponseText({ status: 403, text: async () => 'hello-world' }, { maxBytes: 5 }),
    'hello',
  );
  assert.equal(
    await readBoundedResponseText({ status: 403, json: async () => ({ detail: 'origin_mismatch' }) }),
    '{"detail":"origin_mismatch"}',
  );
  assert.equal(
    await readBoundedResponseText({
      status: 403,
      text: async () => {
        throw new Error('stream broken');
      },
    }),
    '',
  );
  assert.equal(await readBoundedResponseText({ status: 403 }), '');

  // 4. Non-JSON 403 raw text still matches origin_mismatch via buildGatewayAuthHttpFailureResult
  const raw403 = await buildGatewayAuthHttpFailureResult(
    { status: 403, text: async () => 'Forbidden: origin_mismatch' },
    'login',
    5,
    'en',
  );
  assert.equal(raw403.ok, false);
  assert.equal(raw403.originRejected, true);

  // 5. runWithDeadline clears timer and falls back to default on invalid timeoutMs
  const val = await runWithDeadline(0, async (sig) => {
    assert.equal(sig.aborted, false);
    return 'ok';
  });
  assert.equal(val, 'ok');
});
