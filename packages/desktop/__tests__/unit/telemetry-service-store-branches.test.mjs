import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createDesktopTelemetryStore,
  sendDesktopTelemetryPayload,
} from '../../dist/main/telemetryStore.mjs';
import {
  createTelemetryService,
  formatOsMajor,
} from '../../dist/renderer/services/telemetryService.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function withDefinedGlobal(name, descriptor, fn) {
  const prev = Object.getOwnPropertyDescriptor(globalThis, name);
  const fullDesc =
    'get' in descriptor || 'set' in descriptor
      ? { configurable: true, ...descriptor }
      : { configurable: true, writable: true, ...descriptor };
  Object.defineProperty(globalThis, name, fullDesc);
  try {
    return fn();
  } finally {
    if (prev) {
      Object.defineProperty(globalThis, name, prev);
    } else {
      delete globalThis[name];
    }
  }
}

async function withDefinedGlobalsAsync(entries, fn) {
  const saved = entries.map(([name]) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, descriptor] of entries) {
    const fullDesc =
      'get' in descriptor || 'set' in descriptor
        ? { configurable: true, ...descriptor }
        : { configurable: true, writable: true, ...descriptor };
    Object.defineProperty(globalThis, name, fullDesc);
  }
  try {
    return await fn();
  } finally {
    for (const [name, prev] of saved) {
      if (prev) {
        Object.defineProperty(globalThis, name, prev);
      } else {
        delete globalThis[name];
      }
    }
  }
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    _map: map,
  };
}

function createMinimalDom() {
  const listeners = new Map();
  const elementsById = new Map();
  let onboardingVisible = false;
  let mobileOnboardingVisible = false;

  function makeNode(tag = 'div', id = '') {
    const children = [];
    const node = {
      nodeType: 1,
      nodeName: tag.toUpperCase(),
      tagName: tag.toUpperCase(),
      id,
      style: {},
      children,
      childNodes: children,
      parentNode: null,
      ownerDocument: null,
      isConnected: true,
      href: '',
      download: '',
      clicked: false,
      removed: false,
      appendChild(child) {
        child.parentNode = node;
        children.push(child);
        if (child.id) elementsById.set(child.id, child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        return child;
      },
      insertBefore(child, ref) {
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx >= 0) children.splice(idx, 0, child);
        else children.push(child);
        child.parentNode = node;
        return child;
      },
      remove() {
        node.removed = true;
        if (node.id) elementsById.delete(node.id);
        if (node.parentNode) node.parentNode.removeChild(node);
      },
      click() {
        node.clicked = true;
      },
      addEventListener() {},
      removeEventListener() {},
      setAttribute() {},
      removeAttribute() {},
      contains(other) {
        return other === node || children.includes(other);
      },
    };
    return node;
  }

  const rootEl = makeNode('html');
  const headEl = makeNode('head');
  const bodyEl = makeNode('body');
  const doc = {
    nodeType: 9,
    visibilityState: 'visible',
    body: bodyEl,
    head: headEl,
    documentElement: rootEl,
    defaultView: null,
    activeElement: null,
    getElementById(id) {
      if (id === 'react-onboarding-host' && onboardingVisible) {
        return { isConnected: true };
      }
      return elementsById.get(id) ?? null;
    },
    querySelector(sel) {
      if (sel === '[data-testid="mobile-onboarding-page"]' && mobileOnboardingVisible) {
        return { isConnected: true };
      }
      return null;
    },
    querySelectorAll: () => [],
    getElementsByTagName: (tag) => (String(tag).toLowerCase() === 'head' ? [headEl] : []),
    createElement(tag) {
      const el = makeNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    createElementNS(_ns, tag) {
      return doc.createElement(tag);
    },
    createTreeWalker: () => ({ nextNode: () => null }),
    createComment: () => ({ nodeType: 8, remove: () => {}, ownerDocument: doc }),
    createTextNode: () => ({ nodeType: 3, ownerDocument: doc }),
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      listeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    },
    dispatchEvent: () => true,
  };
  rootEl.ownerDocument = doc;
  headEl.ownerDocument = doc;
  bodyEl.ownerDocument = doc;
  const win = {
    document: doc,
    location: { search: '' },
    navigator: { userAgent: '' },
    HTMLIFrameElement: class {},
    HTMLElement: class {},
    Node: class {},
    addEventListener(type, fn) {
      doc.addEventListener(type, fn);
    },
    removeEventListener(type, fn) {
      doc.removeEventListener(type, fn);
    },
  };
  doc.defaultView = win;

  return {
    doc,
    win,
    listeners,
    setOnboardingVisible(v) {
      onboardingVisible = v;
    },
    setMobileOnboardingVisible(v) {
      mobileOnboardingVisible = v;
    },
  };
}

test('telemetryStore branches: malformed disk fields, writeDisk failure, oversized crash marker, send validation', async () => {
  const dir = makeTempDir('hermes-telemetry-store-br-');
  try {
    const filePath = path.join(dir, 'telemetry.json');
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        anonInstallId: '',
        consent: 'invalid_choice',
        consentSchemaVersion: 1.5,
        updatedAtMs: 0,
        pendingQueue: 'not-an-array',
      }),
      'utf8',
    );
    const store = createDesktopTelemetryStore(dir);
    const s = store.getState();
    assert.match(s.anonInstallId, /^[0-9a-f-]{36}$/i);
    assert.equal(s.consent, 'accepted');
    assert.equal(s.consentSchemaVersion, 0);

    // savePendingQueue when consent inactive -> clears/keeps empty
    store.savePendingQueue([{ queuedAtMs: 1, payload: { schema_version: 1 } }]);
    assert.deepEqual(store.loadPendingQueue(), []);

    // writeCrashMarker with non-array stack & oversized payload without stack -> false
    store.setConsent('accepted');
    assert.equal(
      store.writeCrashMarker({
        category: 'electron_main_crash',
        code: 'NON_ARR',
        stack: null,
        recordedAtMs: 100,
      }),
      true,
    );
    assert.equal(
      store.writeCrashMarker({
        category: 'electron_main_crash',
        code: 'X'.repeat(2500),
        stack: [],
        recordedAtMs: 100,
      }),
      false,
    );

    // writeDisk catch when userDataDir points to an existing regular file
    const blockingFile = path.join(dir, 'not-a-dir');
    fs.writeFileSync(blockingFile, 'x', 'utf8');
    const brokenStore = createDesktopTelemetryStore(blockingFile);
    assert.equal(
      brokenStore.writeCrashMarker({
        category: 'electron_main_crash',
        code: 'FAIL_WRITE',
        stack: [],
        recordedAtMs: 1,
      }),
      false,
    );

    // sendDesktopTelemetryPayload edge validations
    const emptyUrl = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: '',
      payload: {},
      isPackaged: false,
    });
    assert.deepEqual(emptyUrl, { ok: false, status: 400 });

    const badUrl = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'not-a-valid-url',
      payload: {},
      isPackaged: false,
    });
    assert.deepEqual(badUrl, { ok: false, status: 400 });

    const badPath = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'http://127.0.0.1:9999/wrong',
      payload: {},
      isPackaged: false,
    });
    assert.deepEqual(badPath, { ok: false, status: 400 });

    const noPortLoopback = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'http://127.0.0.1/v1/telemetry/ingest',
      payload: {},
      isPackaged: false,
    });
    assert.deepEqual(noPortLoopback, { ok: false, status: 400 });

    const arrayPayload = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'http://localhost:8787/v1/telemetry/ingest',
      payload: [],
      isPackaged: false,
    });
    assert.deepEqual(arrayPayload, { ok: false, status: 400 });

    // fetchImpl omitted -> uses globalThis.fetch, returning { ok: false, status: 202 }, { ok: false, status: 500 }, and throwing
    await withDefinedGlobal(
      'fetch',
      {
        value: async () => ({ ok: false, status: 202 }),
      },
      async () => {
        const res202 = await sendDesktopTelemetryPayload({
          store,
          endpointUrl: 'http://localhost:8787/v1/telemetry/ingest',
          payload: { ok: true },
          isPackaged: false,
        });
        assert.deepEqual(res202, { ok: true, status: 202 });
      },
    );
    const res500 = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'http://localhost:8787/v1/telemetry/ingest',
      payload: { ok: true },
      isPackaged: false,
      fetchImpl: async () => ({ ok: false, status: 500 }),
    });
    assert.deepEqual(res500, { ok: false, status: 500 });

    const errRes = await sendDesktopTelemetryPayload({
      store,
      endpointUrl: 'http://localhost:8787/v1/telemetry/ingest',
      payload: { ok: true },
      isPackaged: false,
      fetchImpl: async () => {
        const e = new Error('ETIMEDOUT');
        e.code = 'ETIMEDOUT';
        throw e;
      },
    });
    assert.equal(errRes.ok, false);
    assert.equal(errRes.status, 0);
    assert.equal(errRes.errorCategory, 'ws_connect_timeout');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('telemetryService branches: formatOsMajor, platform/arch mapping, localStorage adapter, DOM modal, and lifecycle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_750_000_000_000 });

  assert.equal(formatOsMajor('desktop_win', ''), '');
  assert.equal(formatOsMajor('android', 'Android 14.0'), 'Android 14.0');
  assert.equal(formatOsMajor('android', 'CustomBuild'), 'Android');
  assert.equal(formatOsMajor('ios', 'CPU OS 17_2 like Mac OS X'), 'iOS 17.2');
  assert.equal(formatOsMajor('ios', 'Unknown'), 'iOS');

  const dom = createMinimalDom();
  const storage = createMemoryStorage();
  storage.setItem('hermes_flux_telemetry_endpoint_override', 'http://127.0.0.1:18999');
  storage.setItem('hermes_flux_telemetry_state', '{bad_json');
  storage.setItem('hermes_flux_telemetry_queue', '{"not":"array"}');

  const createdUrls = [];
  const revokedUrls = [];
  const prevCreateObjUrl = URL.createObjectURL;
  const prevRevokeObjUrl = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const u = 'blob:diag-1';
    createdUrls.push(u);
    return u;
  };
  URL.revokeObjectURL = (u) => {
    revokedUrls.push(u);
  };

  let longTaskCb = null;
  let observerDisconnected = false;
  class FakePerformanceObserver {
    static supportedEntryTypes = ['longtask'];
    constructor(cb) {
      longTaskCb = cb;
    }
    observe() {}
    disconnect() {
      observerDisconnected = true;
    }
  }

  let renderCount = 0;
  let appState = {
    platform: 'linux',
    appVersion: '',
    isSettingsOpen: false,
    gatewayConnected: false,
    gatewayHealthSummary: { slots: [{ connected: false, version: '0.9.1' }] },
  };

  await withDefinedGlobalsAsync(
    [
      ['window', { value: dom.win }],
      ['document', { value: dom.doc }],
      ['location', { value: dom.win.location }],
      ['localStorage', { value: storage }],
      ['PerformanceObserver', { value: FakePerformanceObserver }],
      ['__hermesSuppressTelemetryPrompt', { value: true }],
      ['hermesMobile', { value: 'not-an-object' }],
      [
        'MutationObserver',
        {
          value: class {
            observe() {}
            disconnect() {}
            takeRecords() {
              return [];
            }
          },
        },
      ],
    ],
    async () => {
      // Test service using localStorage fallback (no desktopApi, no mobileBridge)
      const svc = createTelemetryService({
        getState: () => appState,
        getDesktopApi: () => undefined,
        render: () => {
          renderCount += 1;
        },
      });

      // syncPromptVisibility before init is no-op; getSnapshot before init
      svc.syncPromptVisibility();
      assert.deepEqual(svc.getSnapshot(), { enabled: false, anonIdShort: '', recentSummaries: [] });
      await svc.setEnabled(true);
      await svc.resetAnonId();

      await svc.init();
      // Double init is no-op
      await svc.init();

      // LongTask observer fires
      longTaskCb?.({ getEntries: () => [{ duration: 75 }] });

      // Prompt suppressed while __hermesSuppressTelemetryPrompt=true and location.search=''
      svc.notifyOnboardingComplete();
      // Now allow via URLSearchParams(?telemetryPrompt=1), while onboarding visible
      dom.setOnboardingVisible(true);
      svc.syncPromptVisibility();
      dom.setOnboardingVisible(false);
      dom.setMobileOnboardingVisible(true);
      svc.syncPromptVisibility();
      dom.setMobileOnboardingVisible(false);

      // Consent modal is never mounted (opt-out default)
      dom.win.location.search = '?telemetryPrompt=1';
      svc.syncPromptVisibility();
      assert.equal(dom.doc.getElementById('react-telemetry-consent-host'), null);
      svc.syncPromptVisibility();

      // Test localStorage throwing branch during saveState/savePendingQueue
      const origSetItem = storage.setItem;
      storage.setItem = () => {
        throw new Error('quota');
      };
      await svc.setEnabled(true);
      storage.setItem = origSetItem;

      // Also test localStorage.getItem throwing in resolveTelemetryEndpoint + loadPendingQueue
      storage.setItem('hermes_flux_telemetry_queue', JSON.stringify([{ queuedAtMs: 1, payload: { schema_version: 1 } }]));

      // Trigger window error & unhandledrejection with various error shapes + >30 recentErrors
      for (const fn of dom.listeners.get('error') ?? []) {
        fn({ error: { code: 'E_CUSTOM' }, message: 'err1' });
        fn({ error: new TypeError('bad type'), message: 'err2' });
        fn({ error: null, message: 'plain error' });
      }
      for (const fn of dom.listeners.get('unhandledrejection') ?? []) {
        fn({ reason: { code: 'E_REJ' } });
        fn({ reason: new RangeError('range') });
        fn({ reason: 'string reason' });
      }
      for (let i = 0; i < 32; i += 1) {
        svc.captureError('js_uncaught', `E_${i}`, `msg ${i}`);
      }

      // Visibility change hidden / visible / prerender
      dom.doc.visibilityState = 'hidden';
      for (const fn of dom.listeners.get('visibilitychange') ?? []) fn();
      dom.doc.visibilityState = 'visible';
      for (const fn of dom.listeners.get('visibilitychange') ?? []) fn();
      dom.doc.visibilityState = 'prerender';
      for (const fn of dom.listeners.get('visibilitychange') ?? []) fn();

      // resetAnonId via fallback client.resetAnonId
      await svc.resetAnonId();
      assert.ok(svc.getSnapshot().anonIdShort.length > 0);
      svc.setGatewayVersion('1.2.3');

      // exportDiagnostics via DOM anchor download fallback
      const exported = await svc.exportDiagnostics();
      assert.equal(exported, true);
      assert.equal(createdUrls.length, 1);
      t.mock.timers.tick(1100);
      assert.equal(revokedUrls.length, 1);

      // exportDiagnostics when document exists but URL.createObjectURL is unavailable
      URL.createObjectURL = undefined;
      assert.equal(await svc.exportDiagnostics(), false);
      URL.createObjectURL = () => {
        const u = 'blob:diag-1';
        createdUrls.push(u);
        return u;
      };

      // Periodic timer tick
      t.mock.timers.tick(15 * 60_000);

      svc.dispose();
      // Reset mocked timers and flush React's MessageChannel/setTimeout work before restoring window/document
      t.mock.timers.reset();
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(observerDisconnected, true);
      assert.equal(dom.doc.getElementById('react-telemetry-consent-host'), null);
      assert.ok(renderCount >= 2);
    },
  );

  URL.createObjectURL = prevCreateObjUrl;
  URL.revokeObjectURL = prevRevokeObjUrl;
});

test('telemetryService branches: mobileBridge adapter, desktopApi edge cases, dispose mid-init, and disabled export', async () => {
  let mobileSavedState = {
    anonInstallId: '66666666-6666-4666-8666-666666666666',
    consent: 'accepted',
    consentSchemaVersion: 1,
    updatedAtMs: 1000,
  };
  let mobileQueue = [];
  let lifecycleHandlers = null;
  let lifecycleUnbound = false;
  let mobileSaveFileCalled = false;

  await withDefinedGlobalsAsync(
    [
      [
        'hermesMobile',
        {
          value: {
            getSystemInfo: async () => ({ platform: 'ios', arch: 'aarch64', osVersion: 'iOS 17_5', appVersion: '2.0.0' }),
            telemetryLoadState: async () => mobileSavedState,
            telemetrySaveState: async (s) => {
              mobileSavedState = s;
            },
            telemetryLoadPendingQueue: async () => mobileQueue,
            telemetrySavePendingQueue: async (q) => {
              mobileQueue = q;
            },
            onTelemetryLifecycle: (handlers) => {
              lifecycleHandlers = handlers;
              return () => {
                lifecycleUnbound = true;
              };
            },
            saveFile: async () => {
              mobileSaveFileCalled = true;
              return { success: true };
            },
          },
        },
      ],
      [
        'PerformanceObserver',
        {
          get() {
            throw new Error('no PO');
          },
        },
      ],
      [
        'localStorage',
        {
          get() {
            throw new Error('no storage');
          },
        },
      ],
      [
        '__hermesSuppressTelemetryPrompt',
        { value: true },
      ],
      [
        'location',
        {
          get() {
            throw new Error('bad location');
          },
        },
      ],
    ],
    async () => {
      const mobileSvc = createTelemetryService({
        getState: () => ({ platform: 'darwin', appVersion: '1.0.0', isSettingsOpen: false, gatewayConnected: false }),
        getDesktopApi: () => undefined,
        render: () => {},
      });
      await mobileSvc.init();
      await lifecycleHandlers?.onPause?.();
      await lifecycleHandlers?.onResume?.();
      assert.equal(await mobileSvc.exportDiagnostics(), true);
      assert.equal(mobileSaveFileCalled, true);
      mobileSvc.dispose();
      assert.equal(lifecycleUnbound, true);

      // Test remaining arch/platform variants, undefined performance, undefined localStorage, and desktopApi without telemetryResetAnonId
      await withDefinedGlobalsAsync(
        [
          ['performance', { value: undefined }],
          ['localStorage', { value: undefined }],
          ['hermesMobile', { value: { getSystemInfo: async () => ({ platform: 'unknown', arch: 'arm', osVersion: '1.0' }) } }],
        ],
        async () => {
          const localUndefSvc = createTelemetryService({
            getState: () => ({ platform: '', appVersion: '1.0.0', isSettingsOpen: false, gatewayConnected: false }),
            getDesktopApi: () => undefined,
            render: () => {},
          });
          await localUndefSvc.init();
          await localUndefSvc.setEnabled(false);
          localUndefSvc.dispose();
        },
      );

      for (const [plat, arch] of [
        ['windows', 'arm64'],
        ['macos', 'x64'],
        ['linux', 'x86_64'],
        ['android', 'amd64'],
        ['ios', 'x86'],
      ]) {
        const variantSvc = createTelemetryService({
          getState: () => ({ platform: plat, appVersion: '1.0.0', isSettingsOpen: false, gatewayConnected: false }),
          getDesktopApi: () => ({
            getSystemInfo: async () => ({ platform: plat, arch, osVersion: '' }),
            telemetryGetState: async () => ({
              anonInstallId: '77777777-7777-4777-8777-777777777777',
              consent: 'accepted',
              consentSchemaVersion: 1,
              updatedAtMs: 1,
            }),
            telemetrySetConsent: async () => {},
            telemetryConsumeCrashMarker: async () => ({
              category: 'electron_main_crash',
              code: 'M1',
              stack: 'not-array',
            }),
            telemetrySend: async () => ({ ok: true, status: 200 }),
          }),
          render: () => {},
        });
        await variantSvc.init();
        await variantSvc.resetAnonId(); // uses fallback client.resetAnonId because telemetryResetAnonId absent
        variantSvc.dispose();
      }

      // No desktopApi.saveFile, no mobileBridge.saveFile, no document -> exportDiagnostics returns false
      Reflect.deleteProperty(globalThis, 'hermesMobile');
      const bareSvc = createTelemetryService({
        getState: () => ({ platform: 'win32', appVersion: '1.0.0', isSettingsOpen: false, gatewayConnected: false }),
        getDesktopApi: () => ({
          getSystemInfo: async () => {
            throw new Error('sysinfo failed');
          },
          telemetryGetState: async () => ({
            anonInstallId: '77777777-7777-4777-8777-777777777777',
            consent: 'unset',
            consentSchemaVersion: 1,
            updatedAtMs: 1,
          }),
          telemetrySetConsent: async () => {},
          telemetryConsumeCrashMarker: async () => null,
          telemetrySend: async () => ({ ok: false, status: 0 }),
        }),
        render: () => {},
      });
      await bareSvc.init();
      assert.equal(await bareSvc.exportDiagnostics(), false);
      bareSvc.dispose();

      // Dispose mid-init (during getSystemInfo and during telemetryGetState)
      let resolveSysInfo;
      const disposeMidSys = createTelemetryService({
        getState: () => ({ platform: 'macos', appVersion: '1.0.0', isSettingsOpen: false, gatewayConnected: false }),
        getDesktopApi: () => ({
          getSystemInfo: () =>
            new Promise((r) => {
              resolveSysInfo = r;
            }),
        }),
        render: () => {},
      });
      const p1 = disposeMidSys.init();
      disposeMidSys.dispose();
      resolveSysInfo({ platform: 'windows', arch: 'ia32', osVersion: '11' });
      await p1;

      let resolveLoad;
      const disposeMidLoad = createTelemetryService({
        getState: () => ({ platform: 'android', appVersion: '1.0.0', isSettingsOpen: false, gatewayConnected: false }),
        getDesktopApi: () => ({
          telemetryGetState: () =>
            new Promise((r) => {
              resolveLoad = r;
            }),
          telemetrySetConsent: async () => {},
        }),
        render: () => {},
      });
      const p2 = disposeMidLoad.init();
      disposeMidLoad.dispose();
      resolveLoad({
        anonInstallId: '88888888-8888-4888-8888-888888888888',
        consent: 'accepted',
        consentSchemaVersion: 1,
        updatedAtMs: 1,
      });
      await p2;

      // Verify snapshot stays disabled before init resolves and respects persisted declined state afterwards
      let resolveDeclinedLoad;
      let declinedRenderCount = 0;
      const declinedPendingSvc = createTelemetryService({
        getState: () => ({ platform: 'android', appVersion: '1.0.0', isSettingsOpen: false, gatewayConnected: false }),
        getDesktopApi: () => ({
          telemetryGetState: () =>
            new Promise((r) => {
              resolveDeclinedLoad = r;
            }),
          telemetrySetConsent: async () => {},
        }),
        render: () => {
          declinedRenderCount += 1;
        },
      });
      const declinedInitPromise = declinedPendingSvc.init();
      await Promise.resolve();
      assert.equal(declinedPendingSvc.getSnapshot().enabled, false);
      resolveDeclinedLoad({
        anonInstallId: '99999999-9999-4999-8999-999999999999',
        consent: 'declined',
        consentSchemaVersion: 1,
        updatedAtMs: 1,
      });
      await declinedInitPromise;
      assert.equal(declinedPendingSvc.getSnapshot().enabled, false);
      assert.ok(declinedRenderCount >= 1);
      declinedPendingSvc.dispose();
    },
  );
});
