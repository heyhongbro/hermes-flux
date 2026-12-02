import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createFileViewerTransferHelper } from '../../dist/renderer/services/fileViewerTransfer.mjs';

function makeHelper(opts = {}) {
  const state = createInitialState({ platform: 'win32' });
  state.gatewayUrl = 'http://127.0.0.1:8642';
  state.activeSessionId = 'sess-1';
  const toasts = [];
  const helper = createFileViewerTransferHelper({
    getState: () => state,
    getDesktopApi: () => opts.desktopApi,
    resolveFocusedGatewayUrl: (s) => s.gatewayUrl || '',
    resolveOriginGatewayUrl: () => 'http://127.0.0.1:8642',
    readEffectiveProfile: () => 'default',
    t: (k, vars) => (vars ? `${k}:${JSON.stringify(vars)}` : k),
    showToast: (m) => toasts.push(m),
  });
  return { state, toasts, helper };
}

test('fileViewerTransfer: 单文件下载提示、批量下载与系统分享完整闭环', async () => {
  let batchResult = { success: true, savedCount: 2, failedCount: 0 };
  let shareResult = { success: true, sharedCount: 2 };
  const savedCalls = [];
  const batchCalls = [];
  const shareCalls = [];
  const { state, toasts, helper } = makeHelper({
    desktopApi: {
      saveFile: async (o) => {
        savedCalls.push(o);
        return { success: true, filePath: `/dl/${o.fileName}` };
      },
      saveFilesBatch: async (o) => {
        batchCalls.push(o);
        return batchResult;
      },
      shareFiles: async (o) => {
        shareCalls.push(o);
        return shareResult;
      },
    },
  });

  state.openFiles = [
    {
      tabKey: 'gw::/ws/note.md',
      path: '/ws/note.md',
      content: '# Hello',
      language: 'markdown',
      source: 'gateway_api',
    },
  ];
  state.activeFileTabKey = 'gw::/ws/note.md';
  state.activeFilePath = '/ws/note.md';

  await helper.downloadFile();
  assert.equal(savedCalls.length, 1);
  assert.ok(toasts.at(-1)?.includes('inspector.downloadDone'));

  await helper.downloadBatch([{ path: '/ws/note.md', name: 'note.md' }]);
  assert.equal(savedCalls.length, 2);
  assert.equal(batchCalls.length, 0);

  await helper.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.html', src: 'https://cdn.example.com/b.html', name: 'b.html' },
  ]);
  assert.equal(batchCalls.length, 1);
  assert.ok(toasts.at(-1)?.includes('inspector.batchDownloadDone'));

  batchResult = { success: true, savedCount: 1, failedCount: 1 };
  await helper.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'blob:http://localhost/1', name: 'b.png' },
  ]);
  assert.ok(toasts.at(-1)?.includes('inspector.batchDownloadPartial'));

  const beforeCancelCount = toasts.length;
  batchResult = { success: false, canceled: true, savedCount: 0, failedCount: 0 };
  await helper.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
  ]);
  assert.equal(toasts.length, beforeCancelCount);

  await helper.shareFile();
  assert.equal(shareCalls.length, 1);
  await helper.shareItems([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
  ]);
  assert.equal(shareCalls.length, 2);

  shareResult = { success: false, error: 'Share denied' };
  await helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
  assert.ok(toasts.at(-1)?.includes('inspector.shareFailed'));

  const noBridge = makeHelper({});
  await noBridge.helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
  assert.ok(noBridge.toasts.at(-1)?.includes('inspector.shareUnsupported'));

  // 2. Web Share API 回退 (data: URL、纯文本、AbortError 静默、普通报错提示)
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let webShareErr = null;
  const webShared = [];
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      canShare: () => true,
      share: async (payload) => {
        if (webShareErr) throw webShareErr;
        webShared.push(payload);
      },
    },
  });
  try {
    await noBridge.helper.shareItems([
      { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    ]);
    assert.equal(webShared.length, 1);
    webShareErr = Object.assign(new Error('canceled'), { name: 'AbortError' });
    await noBridge.helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
    webShareErr = new Error('share broken');
    await noBridge.helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
    assert.ok(noBridge.toasts.at(-1)?.includes('inspector.shareFailed'));
  } finally {
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc);
    } else {
      delete globalThis.navigator;
    }
  }

  // 3. saveFile 失败提示 & downloadBatch 浏览器多文件回退
  const prevDoc = globalThis.document;
  const clicks = [];
  globalThis.document = {
    getElementById: () => null,
    body: { appendChild() {}, removeChild() {} },
    createElement: () => ({ href: '', download: '', click() { clicks.push(this.download); } }),
  };
  try {
    await noBridge.helper.downloadBatch([
      { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
      { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
    ]);
    assert.deepEqual(clicks, ['a.png', 'b.png']);
  } finally {
    globalThis.document = prevDoc;
  }

  // 4. 原生桥异常 & Capacitor 运行时分支
  const errBridge = makeHelper({
    desktopApi: {
      saveFile: async () => ({ success: false, error: 'disk full' }),
      saveFilesBatch: async () => { throw new Error('ipc down'); },
      shareFiles: async () => { throw new Error('share ipc down'); },
    },
  });
  await errBridge.helper.downloadMedia({ path: '/out/x.png', src: 'data:image/png;base64,AA==', name: 'x.png' });
  assert.ok(errBridge.toasts.at(-1)?.includes('inspector.downloadFailed'));
  await errBridge.helper.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
  ]);
  assert.ok(errBridge.toasts.at(-1)?.includes('inspector.downloadFailed'));
  await errBridge.helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
  assert.ok(errBridge.toasts.at(-1)?.includes('inspector.shareFailed'));

  // 5. 空列表守卫、Capacitor 运行时提示、纯文本 Web Share 与 canShare=false 回退
  await errBridge.helper.downloadBatch([]);
  await errBridge.helper.shareFile('missing');
  await errBridge.helper.shareItems([]);

  const prevWin = globalThis.window;
  const prevNavDesc2 = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = { Capacitor: { isNativePlatform: () => true } };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      canShare: (p) => Boolean(p?.files?.some((f) => f.name === 'plain.txt')),
      share: async () => {},
    },
  });
  try {
    const capBridge = makeHelper({
      desktopApi: {
        saveFile: async () => ({ success: true, filePath: 'file:///docs/HermesFlux/x.png' }),
        saveFilesBatch: async () => ({ success: true, savedCount: 2, failedCount: 0 }),
      },
    });
    await capBridge.helper.downloadMedia({ path: '/out/x.png', src: 'data:image/png;base64,AA==', name: 'x.png' });
    assert.ok(capBridge.toasts.at(-1)?.includes('inspector.savedToDevice'));
    await capBridge.helper.downloadBatch([
      { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
      { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
    ]);
    assert.ok(capBridge.toasts.at(-1)?.includes('inspector.batchDownloadMobileDone'));

    await noBridge.helper.shareItems([{ path: '/out/plain.txt', src: '', name: 'plain.txt' }]);
    noBridge.state.openFiles = [{ tabKey: 'gw::/ws/plain.txt', path: '/ws/plain.txt', content: 'hello', language: 'text', source: 'gateway_api' }];
    await noBridge.helper.shareFile('gw::/ws/plain.txt');
    // canShare false -> shareUnsupported
    await noBridge.helper.shareItems([{ path: '/out/nope.png', src: 'data:image/png;base64,AA==', name: 'nope.png' }]);
    assert.ok(noBridge.toasts.at(-1)?.includes('inspector.shareUnsupported'));
  } finally {
    globalThis.window = prevWin;
    if (prevNavDesc2) Object.defineProperty(globalThis, 'navigator', prevNavDesc2);
    else delete globalThis.navigator;
  }
});
