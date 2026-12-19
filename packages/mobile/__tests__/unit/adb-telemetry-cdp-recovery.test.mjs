import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  evalJsWithCdpRecovery,
  isTransientWebViewCdpError,
  TELEMETRY_RELOAD_READY_EXPR,
} from '../adb-telemetry-verifier.mjs';

test('isTransientWebViewCdpError matches transient CDP disconnect/navigation errors and rejects eval/assertion errors', () => {
  const transientSamples = [
    new Error('WebView CDP WebSocket closed'),
    new Error('WebView CDP WebSocket closed (pending Runtime.evaluate: doc.click)'),
    new Error('WebView CDP WebSocket not open'),
    new Error('Execution context was destroyed.'),
    new Error('Cannot find context with specified id'),
    new Error('Inspected target navigated or closed'),
    new Error('Target closed'),
  ];
  for (const err of transientSamples) {
    assert.equal(
      isTransientWebViewCdpError(err),
      true,
      `Expected transient match for: ${err.message}`,
    );
  }

  const nonTransientSamples = [
    new Error('WebView CDP eval error: {"text":"ReferenceError: foo is not defined"}'),
    new Error('AssertionError: expected false to equal true'),
    new Error(''),
    null,
    undefined,
  ];
  for (const err of nonTransientSamples) {
    assert.equal(
      isTransientWebViewCdpError(err),
      false,
      `Expected non-transient classification for: ${String(err)}`,
    );
  }
});

test('evalJsWithCdpRecovery returns immediately on success without reconnecting', async () => {
  let reconnectCalls = 0;
  let closeCalls = 0;
  const recordedExceptions = [];
  let active = {
    evalJs: async (expr) => `ok:${expr}`,
    drainExceptions: () => [],
    close: () => {
      closeCalls += 1;
    },
  };

  const result = await evalJsWithCdpRecovery({
    getCdp: () => active,
    setCdp: (next) => {
      active = next;
    },
    reconnect: async () => {
      reconnectCalls += 1;
      return active;
    },
    recordExceptions: (items) => recordedExceptions.push(...items),
    expression: '1 + 1',
  });

  assert.equal(result, 'ok:1 + 1');
  assert.equal(reconnectCalls, 0);
  assert.equal(closeCalls, 0);
  assert.deepEqual(recordedExceptions, []);
});

test('evalJsWithCdpRecovery drains exceptions, closes stale handle, reconnects, and retries on transient WebView close', async () => {
  const recordedExceptions = [];
  let closeCalls = 0;
  let reconnectCalls = 0;

  const staleHandle = {
    evalJs: async () => {
      throw new Error('WebView CDP WebSocket closed');
    },
    drainExceptions: () => ['TypeError: stale exception before reload'],
    close: () => {
      closeCalls += 1;
    },
  };

  const freshHandle = {
    evalJs: async (expr) => `recovered:${expr}`,
    drainExceptions: () => [],
    close: () => {},
  };

  let active = staleHandle;
  const value = await evalJsWithCdpRecovery({
    getCdp: () => active,
    setCdp: (next) => {
      active = next;
    },
    reconnect: async () => {
      reconnectCalls += 1;
      return freshHandle;
    },
    recordExceptions: (items) => recordedExceptions.push(...items),
    expression: 'Boolean(window.hermesMobile)',
    maxAttempts: 2,
  });

  assert.equal(value, 'recovered:Boolean(window.hermesMobile)');
  assert.equal(closeCalls, 1);
  assert.equal(reconnectCalls, 1);
  assert.equal(active, freshHandle);
  assert.deepEqual(recordedExceptions, ['TypeError: stale exception before reload']);
});

test('evalJsWithCdpRecovery does not reconnect on WebView CDP eval JS exceptions', async () => {
  let reconnectCalls = 0;
  let closeCalls = 0;
  let active = {
    evalJs: async () => {
      throw new Error('WebView CDP eval error: {"text":"Uncaught"}');
    },
    drainExceptions: () => [],
    close: () => {
      closeCalls += 1;
    },
  };

  await assert.rejects(
    () =>
      evalJsWithCdpRecovery({
        getCdp: () => active,
        setCdp: (next) => {
          active = next;
        },
        reconnect: async () => {
          reconnectCalls += 1;
          return active;
        },
        expression: 'brokenCall()',
        maxAttempts: 3,
      }),
    /WebView CDP eval error/,
  );

  assert.equal(reconnectCalls, 0);
  assert.equal(closeCalls, 0);
});

test('evalJsWithCdpRecovery re-throws after exhausting maxAttempts on persistent transient failure', async () => {
  let reconnectCalls = 0;
  let evalCalls = 0;
  const makeFailingHandle = () => ({
    evalJs: async () => {
      evalCalls += 1;
      throw new Error(`WebView CDP WebSocket closed (attempt ${evalCalls})`);
    },
    drainExceptions: () => [],
    close: () => {},
  });

  let active = makeFailingHandle();
  await assert.rejects(
    () =>
      evalJsWithCdpRecovery({
        getCdp: () => active,
        setCdp: (next) => {
          active = next;
        },
        reconnect: async () => {
          reconnectCalls += 1;
          return makeFailingHandle();
        },
        expression: 'poll()',
        maxAttempts: 3,
      }),
    /WebView CDP WebSocket closed \(attempt 3\)/,
  );

  assert.equal(evalCalls, 3);
  assert.equal(reconnectCalls, 2);
});

test('TELEMETRY_RELOAD_READY_EXPR returns false safely when documentElement is null or mid-reload', () => {
  assert.equal(
    vm.runInNewContext(TELEMETRY_RELOAD_READY_EXPR, {
      window: {},
      document: { documentElement: null },
    }),
    false,
  );
  assert.equal(
    vm.runInNewContext(TELEMETRY_RELOAD_READY_EXPR, {
      window: { hermesMobile: { telemetrySaveState: () => {} } },
      document: { documentElement: {} },
    }),
    false,
  );
  assert.equal(
    vm.runInNewContext(TELEMETRY_RELOAD_READY_EXPR, {
      window: { __hfReloadPending: '1', hermesMobile: { telemetrySaveState: () => {} } },
      document: { documentElement: { dataset: { telemetryReady: 'true' } } },
    }),
    false,
  );
  assert.equal(
    vm.runInNewContext(TELEMETRY_RELOAD_READY_EXPR, {
      window: { hermesMobile: { telemetrySaveState: () => {} } },
      document: { documentElement: { dataset: { telemetryReady: 'true' } } },
    }),
    true,
  );
});

