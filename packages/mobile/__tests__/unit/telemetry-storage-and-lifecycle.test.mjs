import assert from 'node:assert/strict';
import test from 'node:test';
import { TelemetryClient } from '@hermes-flux/core';
import { createCapacitorPlatformBridge } from '../../dist/capacitor-bridge.mjs';

function createMemoryFilesystem() {
  const files = new Map();
  const keyFor = (directory, filePath) => `${String(directory ?? 'DATA')}::${filePath}`;
  return {
    files,
    readFile: async ({ path, directory }) => {
      const key = keyFor(directory, path);
      if (!files.has(key)) throw new Error(`ENOENT: ${key}`);
      return { data: files.get(key) };
    },
    writeFile: async ({ path, directory, data }) => {
      const key = keyFor(directory, path);
      files.set(key, String(data));
      return { uri: `file:///data/${path}` };
    },
  };
}

function createMockAppPlugin() {
  const listeners = new Map();
  return {
    getInfo: async () => ({ version: '0.1.4', build: '1', id: 'com.hermesflux.app', name: 'Hermes Flux' }),
    minimizeApp: async () => {},
    addListener: async (eventName, fn) => {
      const arr = listeners.get(eventName) ?? [];
      arr.push(fn);
      listeners.set(eventName, arr);
      return {
        remove: async () => {
          listeners.set(
            eventName,
            (listeners.get(eventName) ?? []).filter((f) => f !== fn),
          );
        },
      };
    },
    emit: (eventName, payload) => {
      for (const fn of listeners.get(eventName) ?? []) {
        fn(payload);
      }
    },
  };
}

test('TTT-L2-ANDROID-01: Capacitor bridge persists telemetry state & queue in Directory.Data with 5-batch cap', async () => {
  const fsMock = createMemoryFilesystem();
  const appMock = createMockAppPlugin();
  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    filesystem: fsMock,
    app: appMock,
    isPluginAvailable: (name) => name === 'App',
  });

  assert.equal(await bridge.telemetryLoadState(), null);
  assert.deepEqual(await bridge.telemetryLoadPendingQueue(), []);

  await bridge.telemetrySaveState({
    anonInstallId: 'android-uuid-1',
    consent: 'accepted',
    consentSchemaVersion: 1,
    updatedAtMs: 1_750_000_000_000,
  });

  const savedState = await bridge.telemetryLoadState();
  assert.equal(savedState?.anonInstallId, 'android-uuid-1');
  assert.equal(fsMock.files.has('DATA::telemetry-state.json'), true);

  // Queue caps at 5 batches on save
  const oversizedQueue = Array.from({ length: 7 }, (_, i) => ({
    queuedAtMs: 1_750_000_000_000 + i,
    kind: 'periodic',
    payload: { schema_version: 1, anon_id: `id-${i}` },
  }));
  await bridge.telemetrySavePendingQueue(oversizedQueue);
  const loadedQueue = await bridge.telemetryLoadPendingQueue();
  assert.equal(loadedQueue.length, 5);
  assert.equal(loadedQueue[0].payload.anon_id, 'id-2');
  assert.equal(fsMock.files.has('DATA::telemetry-queue.json'), true);
});

test('TTT-L2-ANDROID-02: Android appStateChange(false) persists queue with 0 fetch calls, and resume flushes', async () => {
  const fsMock = createMemoryFilesystem();
  const appMock = createMockAppPlugin();
  const prevWin = globalThis.window;
  const dispatched = [];
  globalThis.window = {
    innerWidth: 390,
    innerHeight: 844,
    addEventListener: () => {},
    dispatchEvent: (ev) => {
      dispatched.push(ev.type);
      return true;
    },
  };

  try {
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      filesystem: fsMock,
      app: appMock,
      isPluginAvailable: (name) => name === 'App',
    });

    const sent = [];
    const client = new TelemetryClient({
      controlPlaneUrl: 'https://cloud.hermesflux.com',
      platform: 'android',
      arch: 'arm64',
      osMajor: 'Android 14',
      appVersion: '0.1.4',
      adapter: {
        loadState: () => bridge.telemetryLoadState(),
        saveState: (s) => bridge.telemetrySaveState(s),
        loadPendingQueue: () => bridge.telemetryLoadPendingQueue(),
        savePendingQueue: (items) => bridge.telemetrySavePendingQueue(items),
      },
      fetchImpl: async (url, init) => {
        sent.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify({ ok: true }), { status: 202 });
      },
    });

    await client.init();
    await client.setConsent('accepted');
    const unbind = bridge.onTelemetryLifecycle({
      onPause: () => client.persistQueueOnPause(),
      onResume: () => client.flushOnResume(),
    });

    client.recordPerfSample('first_render_ms', 142);

    // Pause -> 0 network fetches, persists queue to Directory.Data
    appMock.emit('appStateChange', { isActive: false });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sent.length, 0);
    assert.equal((await bridge.telemetryLoadPendingQueue()).length, 1);

    // Resume -> flushes persisted queue to network and clears queue file
    appMock.emit('appStateChange', { isActive: true });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].perf[0].metric, 'first_render_ms');
    assert.equal((await bridge.telemetryLoadPendingQueue()).length, 0);

    unbind();
    client.dispose();
  } finally {
    globalThis.window = prevWin;
  }
});

test('TTT-L2-ANDROID-03: onTelemetryLifecycle unsubscribes cleanly and isolates handler errors', async () => {
  const fsMock = createMemoryFilesystem();
  const appMock = createMockAppPlugin();
  const bridge = createCapacitorPlatformBridge({
    platform: 'android',
    filesystem: fsMock,
    app: appMock,
    isPluginAvailable: (name) => name === 'App',
  });

  let healthyCalls = 0;
  const unsubThrow = bridge.onTelemetryLifecycle({
    onPause: async () => {
      throw new Error('pause handler failed');
    },
  });
  const unsubHealthy = bridge.onTelemetryLifecycle({
    onPause: async () => {
      healthyCalls += 1;
    },
  });

  appMock.emit('appStateChange', { isActive: false });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(healthyCalls, 1);

  unsubThrow();
  unsubHealthy();
  appMock.emit('appStateChange', { isActive: false });
  await Promise.resolve();
  assert.equal(healthyCalls, 1);

  // Concurrent telemetrySavePendingQueue writes serialize cleanly and keep the latest write
  await Promise.all([
    bridge.telemetrySavePendingQueue([
      { queuedAtMs: 1, kind: 'startup', payload: { schema_version: 1, anon_id: 'first' } },
    ]),
    bridge.telemetrySavePendingQueue([
      { queuedAtMs: 2, kind: 'periodic', payload: { schema_version: 1, anon_id: 'second' } },
    ]),
  ]);
  const finalQueue = await bridge.telemetryLoadPendingQueue();
  assert.equal(finalQueue.length, 1);
  assert.equal(finalQueue[0].payload.anon_id, 'second');
});
