import assert from 'node:assert/strict';
import test from 'node:test';

const { createCapacitorPlatformBridge } = await import('../../dist/capacitor-bridge.mjs');

test('Part B.3 & B.4: mobile bridge saveFile ensures Relay connected, never opens *.relay.hermes.internal externally, pre-checks Content-Length, and coalesces duplicate active resumes', async () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevFetch = globalThis.fetch;

  const dispatched = [];
  const winListeners = new Map();
  globalThis.window = {
    innerWidth: 390,
    innerHeight: 844,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      dispatched.push(ev.type);
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
      return true;
    },
  };
  globalThis.document = {
    documentElement: { setAttribute() {}, style: { setProperty() {} } },
  };

  try {
    const appListeners = new Map();
    const browserOpened = [];
    const bridge = createCapacitorPlatformBridge({
      platform: 'android',
      isPluginAvailable: (name) => name === 'App' || name === 'Browser' || name === 'Filesystem',
      app: {
        getInfo: async () => ({ version: '0.1.4' }),
        minimizeApp: async () => {},
        addListener: async (ev, fn) => {
          appListeners.set(ev, fn);
          return { remove: async () => {} };
        },
      },
      browser: {
        open: async (opts) => {
          browserOpened.push(opts.url);
        },
        addListener: async () => ({ remove: async () => {} }),
      },
      filesystem: {
        readFile: async ({ path: p }) => {
          if (p === '/local/source.bin') return { data: 'SGVsbG8=' };
          throw new Error('ENOENT');
        },
        writeFile: async () => ({ uri: 'file:///downloads/out.png' }),
        getUri: async () => ({ uri: 'file:///downloads/out.png' }),
      },
    });

    // 1. saveFile on a Relay synthetic URL when not connected must NOT redirect *.relay.hermes.internal to external browser
    const saveRes = await bridge.saveFile({
      fileName: 'chart.png',
      content: '',
      remoteUrl: 'https://inst_mobile_test.relay.hermes.internal/api/fs/download?path=%2Fout%2Fchart.png',
    });
    assert.equal(saveRes.success, false);
    assert.equal(
      browserOpened.some((u) => u.includes('.relay.hermes.internal')),
      false,
      'Mobile saveFile must NEVER open *.relay.hermes.internal in external browser',
    );
    assert.match(
      saveRes.error || '',
      /Relay account not logged in|Relay tunnel connect failed/i,
      'Mobile saveFile must call ensureRelayConnected() before downloading relay URL',
    );

    // 2. httpProxy Content-Length pre-check avoids downloading >50MB before rejecting 413
    let blobCalled = false;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({
        'content-type': 'image/png',
        'content-length': String(60 * 1024 * 1024),
      }),
      body: { cancel: async () => {} },
      blob: async () => {
        blobCalled = true;
        return new Blob([new Uint8Array(8)], { type: 'image/png' });
      },
    });
    await assert.rejects(
      () => bridge.httpProxy({ baseUrl: 'https://gw.example.com', path: '/api/fs/download?path=huge.png', method: 'GET' }),
      /413/,
    );
    assert.equal(blobCalled, false, 'Mobile httpProxy must reject >50MB Content-Length BEFORE calling res.blob()');

    // 3. Duplicate active appStateChange notifications coalesce to a single hermes-mobile-resume
    dispatched.length = 0;
    appListeners.get('appStateChange')?.({ isActive: false });
    appListeners.get('appStateChange')?.({ isActive: true });
    appListeners.get('appStateChange')?.({ isActive: true });
    assert.deepEqual(
      dispatched.filter((t) => t === 'hermes-mobile-resume'),
      ['hermes-mobile-resume'],
      'Duplicate active appStateChange must coalesce to 1 hermes-mobile-resume event',
    );

    // 4. Mobile relayIsTunnelConnected & relayPingTunnel when disconnected
    assert.equal(bridge.relayIsTunnelConnected('inst_mobile_test'), false);
    assert.deepEqual(await bridge.relayPingTunnel('inst_mobile_test', 1000), { ok: false, connected: false });

    // 5. saveFile /api/fs/download 404 -> /api/files/download fallback + data: URL + sourcePath
    const fetchedUrls = [];
    globalThis.fetch = async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes('/api/fs/download')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(new Uint8Array([72, 105]), { status: 200 });
    };
    const fallbackSave = await bridge.saveFile({
      fileName: 'hi.bin',
      content: '',
      remoteUrl: 'https://gw.example.com/api/fs/download?path=%2Fout%2Fhi.bin',
    });
    assert.equal(fallbackSave.success, true);
    assert.ok(fetchedUrls.some((u) => u.includes('/api/files/download')));

    const dataUrlSave = await bridge.saveFile({
      fileName: 'inline.txt',
      content: 'data:text/plain;base64,SGk=',
    });
    assert.equal(dataUrlSave.success, true);

    const dataUrlNoComma = await bridge.saveFile({
      fileName: 'inline2.txt',
      content: 'data:SGk=',
    });
    assert.equal(dataUrlNoComma.success, true);

    const sourcePathSave = await bridge.saveFile({
      fileName: 'from-local.bin',
      content: '',
      sourcePath: '/local/source.bin',
    });
    assert.equal(sourcePathSave.success, true);
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.fetch = prevFetch;
  }
});
