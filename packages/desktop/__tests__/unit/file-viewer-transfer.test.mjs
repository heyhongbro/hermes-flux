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

  batchResult = { success: true, savedCount: 2, failedCount: 0 };
  await helper.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,SGk=', name: 'a.png' },
    { path: '/out/b.html', src: 'https://cdn.example.com/b.html', name: 'b.html' },
    { path: '/out/c.blob', src: 'blob:http://localhost/c', name: 'c.blob' },
    { path: '', src: '' },
  ]);
  assert.equal(batchCalls.length, 1);
  assert.equal(batchCalls[0].title, 'inspector.artifactsBatchDownload:{"count":"3"}');
  assert.equal(batchCalls[0].items[0].isBase64, true);
  assert.equal(batchCalls[0].items[1].isBase64, false);
  assert.equal(batchCalls[0].items[1].remoteUrl, 'https://cdn.example.com/b.html');
  assert.equal(batchCalls[0].items[2].isBase64, false);
  assert.equal(batchCalls[0].items[2].content, 'blob:http://localhost/c');
  assert.equal(toasts.at(-1), 'inspector.batchDownloadDone:{"count":"2"}');

  batchResult = { success: true, savedCount: 1, failedCount: 1 };
  await helper.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'blob:http://localhost/1', name: 'b.png' },
  ]);
  assert.equal(toasts.at(-1), 'inspector.batchDownloadPartial:{"saved":"1","failed":"1"}');

  const beforeCancelCount = toasts.length;
  batchResult = { success: false, canceled: true, savedCount: 0, failedCount: 0 };
  await helper.downloadBatch([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
  ]);
  assert.equal(toasts.length, beforeCancelCount);

  await helper.shareFile();
  assert.equal(shareCalls.length, 1);
  assert.equal(shareCalls[0].title, 'note.md');
  assert.equal(shareCalls[0].dialogTitle, 'inspector.shareDialogTitle');
  await helper.shareItems([
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
  ]);
  assert.equal(shareCalls.length, 2);
  assert.equal(shareCalls[1].title, 'inspector.shareBatchTitle:{"count":"2"}');

  shareResult = { success: false, error: 'Share denied' };
  await helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
  assert.equal(toasts.at(-1), 'inspector.shareFailed:{"error":"Share denied"}');

  const noBridge = makeHelper({});
  await noBridge.helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
  assert.equal(noBridge.toasts.at(-1), 'inspector.shareUnsupported');

  // 2. Web Share API 回退 (data: URL、纯文本、AbortError 静默、普通报错提示、无 canShare)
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
      { path: '/out/a.png', src: 'data:image/png;base64,SGk=', name: 'a.png' },
    ]);
    assert.equal(webShared.length, 1);
    assert.equal(webShared[0].title, 'a.png');
    assert.equal(webShared[0].files[0].type, 'image/png');
    assert.deepEqual([...new Uint8Array(await webShared[0].files[0].arrayBuffer())], [72, 105]);
    // Without canShare, still shares directly
    globalThis.navigator.canShare = undefined;
    noBridge.state.openFiles = [{ tabKey: 'plain', path: '/ws/plain.txt', content: 'body-txt', source: 'gateway_api' }];
    await noBridge.helper.shareFile('plain');
    assert.equal(webShared[1].files[0].type, 'text/plain;charset=utf-8');
    assert.equal(await webShared[1].files[0].text(), 'body-txt');
    const lenBeforeAbort = noBridge.toasts.length;
    webShareErr = Object.assign(new Error('canceled'), { name: 'AbortError' });
    await noBridge.helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
    assert.equal(noBridge.toasts.length, lenBeforeAbort);
    webShareErr = new Error('share broken');
    await noBridge.helper.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' }]);
    assert.equal(noBridge.toasts.at(-1), 'inspector.shareFailed:{"error":"share broken"}');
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

  // 6. 补充全路径矩阵：resolveOpenFileSaveItem (blob/isLoading/isBinary/isTooLarge/hermes-media/local)、
  //    resolveTransferSaveItem (https/blob/gatewayId/sourcePath/empty)、浏览器 anchor 下载 MIME 与 native fallback
  const createdAnchors = [];
  const blobPayloads = [];
  const revokedUrls = [];
  let appendCount = 0;
  let removeCount = 0;
  let anchorClicks = 0;
  let pendingTimeoutFn = null;
  const prevDoc6 = globalThis.document;
  const prevCreateUrl = globalThis.URL?.createObjectURL;
  const prevRevokeUrl = globalThis.URL?.revokeObjectURL;
  const dlBtn = { style: { color: '' } };
  globalThis.document = {
    getElementById: (id) => (id === 'btn-file-download' ? dlBtn : null),
    body: {
      appendChild() { appendCount += 1; },
      removeChild() { removeCount += 1; },
    },
    createElement: (tag) => {
      const a = { tag, href: '', download: '', click() { anchorClicks += 1; } };
      createdAnchors.push(a);
      return a;
    },
  };
  if (globalThis.URL) {
    globalThis.URL.createObjectURL = (blob) => {
      blobPayloads.push(blob);
      return 'blob:mock-url';
    };
    globalThis.URL.revokeObjectURL = (u) => revokedUrls.push(u);
  }
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => {
    pendingTimeoutFn = fn;
    return 0;
  };
  const origWarn6 = console.warn;
  console.warn = () => {};

  try {
    // 6a. native saveFile fallback (throw / canceled / error) + per-extension browser download + bin/loading/tooLarge
    const saveCalls6 = [];
    const { state: s6, toasts: t6, helper: h6 } = makeHelper({
      desktopApi: {
        saveFile: async (o) => {
          saveCalls6.push(o);
          if (o.fileName === 'throw.html') throw new Error('dialog crashed');
          if (o.fileName === 'cancel.txt') return { success: false, canceled: true };
          if (o.fileName === 'fail.txt') return { success: false, canceled: false, error: 'denied' };
          return { success: true };
        },
      },
    });
    s6.openFiles = [
      { tabKey: 'blob', path: '/ws/pic.blob', content: 'blob:http://localhost/b1', source: 'gateway_api' },
      { tabKey: 'throw', path: '/ws/throw.html', content: '<h1>H</h1>', source: 'gateway_api' },
      { tabKey: 'json', path: '/ws/data.json', content: '{"a":1}', source: 'gateway_api' },
      { tabKey: 'md', path: '/ws/readme.markdown', content: '# M', source: 'gateway_api' },
      { tabKey: 'stream', path: '/ws/clip.mp4', content: 'hermes-media://id1', source: 'gateway_api' },
      { tabKey: 'loading', path: '/ws/wait.bin', isLoading: true, content: '', source: 'gateway_api' },
      { tabKey: 'bin', path: '/ws/b.bin', isBinary: true, content: 'raw', source: 'gateway_api' },
      { tabKey: 'large', path: '/ws/l.log', isTooLarge: true, content: 'raw', source: 'gateway_api' },
      { tabKey: 'http', path: 'http://cdn.local/f.txt', content: '', source: 'gateway_api' },
      { tabKey: 'local', path: '/ws/local.png', content: 'RAW', source: 'local_fs' },
      { tabKey: 'cancel', path: '/ws/cancel.txt', content: 'x', source: 'gateway_api' },
      { tabKey: 'fail', path: '/ws/fail.txt', content: 'x', source: 'gateway_api' },
    ];

    // Non-Capacitor blob skips desktopApi.saveFile -> browser anchor download
    await h6.downloadFile('blob');
    assert.equal(createdAnchors.at(-1)?.tag, 'a');
    assert.equal(createdAnchors.at(-1)?.href, 'blob:http://localhost/b1');
    assert.equal(dlBtn.style.color, 'var(--primary)');
    pendingTimeoutFn?.();
    assert.equal(dlBtn.style.color, '');

    // saveFile throws -> falls back to browser Blob anchor download (text/html -> create/revokeObjectURL)
    const beforeAppend = appendCount;
    await h6.downloadFile('throw');
    assert.equal(createdAnchors.at(-1)?.tag, 'a');
    assert.equal(createdAnchors.at(-1)?.href, 'blob:mock-url');
    assert.equal(blobPayloads.at(-1)?.type, 'text/html;charset=utf-8');
    assert.equal(await blobPayloads.at(-1)?.text(), '<h1>H</h1>');
    assert.equal(appendCount, beforeAppend + 1);
    assert.equal(removeCount, beforeAppend + 1);
    assert.ok(anchorClicks > 0);
    assert.deepEqual(revokedUrls, ['blob:mock-url']);

    await h6.downloadFile('cancel');
    const toastLenBeforeFail = t6.length;
    await h6.downloadFile('fail');
    assert.equal(t6.at(-1), 'inspector.downloadFailed:{"error":"denied"}');
    assert.equal(t6.length, toastLenBeforeFail + 1);

    for (const k of ['stream', 'loading', 'bin', 'large']) {
      await h6.downloadFile(k);
      assert.ok(saveCalls6.at(-1)?.remoteUrl?.includes('/api/fs/download'));
      assert.equal(saveCalls6.at(-1)?.content, saveCalls6.at(-1)?.remoteUrl);
    }
    await h6.downloadFile('http');
    assert.equal(saveCalls6.at(-1)?.remoteUrl, 'http://cdn.local/f.txt');
    await h6.downloadFile('local');
    assert.equal(saveCalls6.at(-1)?.sourcePath, '/ws/local.png');

    // http:// + no-gateway remote fallback in resolveOpenFileSaveItem
    await h6.downloadMedia({ path: '/ws/none.txt', src: 'http://cdn.local/x.txt', name: 'x.txt' });
    assert.equal(saveCalls6.at(-1)?.remoteUrl, 'http://cdn.local/x.txt');
    await h6.downloadMedia({ path: '/ws/gw-item.txt', src: '', gatewayId: 'gw-9' });
    assert.ok(saveCalls6.at(-1)?.remoteUrl?.includes('/api/fs/download'));

    // 6b. No desktopApi -> JSON, htm, md, plain fallback + saveFile batch fallback (no saveFilesBatch)
    const { toasts: tBrowser, helper: hBrowser } = makeHelper({});
    await hBrowser.downloadMedia({ path: 'C:\\ws\\cfg.json?v=1', src: '' });
    assert.equal(createdAnchors.at(-1)?.download, 'cfg.json');
    await hBrowser.downloadBatch([
      { path: '/ws/no-src.txt', src: '' },
      { path: '/ws/b.html', src: 'https://cdn/b.html', name: 'b.html' },
    ]);
    assert.equal(tBrowser.at(-1), 'inspector.batchDownloadDone:{"count":"2"}');

    // Browser text Blob for json, htm, md, plain & binary without gatewayUrl
    await hBrowser.downloadMedia({ src: '', path: '' }); // null early return
    const { state: sB, helper: hB2 } = makeHelper({});
    sB.gatewayUrl = '';
    sB.openFiles = [
      { tabKey: 'j', path: '/ws/a.json', content: '{}', source: 'gateway_api' },
      { tabKey: 'h', path: '/ws/a.htm', content: '<p>A</p>', source: 'gateway_api' },
      { tabKey: 'md1', path: '/ws/a.md', content: '# B', source: 'gateway_api' },
      { tabKey: 'm', path: '/ws/a.markdown', content: '# A', source: 'gateway_api' },
      { tabKey: 't', path: '/ws/Makefile', content: 'abc', source: 'gateway_api' },
      { tabKey: 'e', path: '/ws/empty.txt', content: '', source: 'local_fs' },
      { tabKey: 'nogw-bin', path: '/ws/b.bin', isBinary: true, content: 'raw', source: 'gateway_api' },
    ];
    await hB2.downloadFile('j');
    assert.equal(blobPayloads.at(-1)?.type, 'application/json;charset=utf-8');
    await hB2.downloadFile('h');
    assert.equal(blobPayloads.at(-1)?.type, 'text/html;charset=utf-8');
    await hB2.downloadFile('md1');
    assert.equal(blobPayloads.at(-1)?.type, 'text/markdown;charset=utf-8');
    await hB2.downloadFile('m');
    assert.equal(blobPayloads.at(-1)?.type, 'text/markdown;charset=utf-8');
    await hB2.downloadFile('t');
    assert.equal(blobPayloads.at(-1)?.type, 'text/plain;charset=utf-8');
    const blobCountBeforeEmpty = blobPayloads.length;
    await hB2.downloadFile('e');
    await hB2.downloadFile('nogw-bin');
    assert.equal(blobPayloads.length, blobCountBeforeEmpty);

    // 6c. saveFile loop fallback for downloadBatch (no saveFilesBatch): all-ok, partial, canceled, error + remoteUrl payload check
    let loopMode = 'allOk';
    const loopCalls = [];
    const { toasts: tLoop, helper: hLoop } = makeHelper({
      desktopApi: {
        saveFile: async (o) => {
          loopCalls.push(o);
          if (loopMode === 'cancel') return { success: false, canceled: true };
          if (loopMode === 'allFail') return { success: false, error: 'loop-err' };
          if (loopMode === 'allFailNoMsg') return { success: false };
          if (loopMode === 'throw') throw 'raw-loop-err';
          if (loopMode === 'partial' && o.fileName === 'fail.png') return { success: false, error: 'item-fail' };
          return { success: true };
        },
      },
    });
    const batchPair = [
      { path: '/out/ok.png', src: 'data:image/png;base64,AA==', name: 'ok.png' },
      { path: '/out/fail.png', src: 'https://cdn/fail.png', name: 'fail.png' },
    ];
    await hLoop.downloadBatch(batchPair);
    assert.equal(tLoop.at(-1), 'inspector.batchDownloadDone:{"count":"2"}');
    assert.equal(loopCalls[1].content, 'https://cdn/fail.png');
    assert.equal(loopCalls[1].remoteUrl, 'https://cdn/fail.png');
    loopMode = 'partial';
    await hLoop.downloadBatch(batchPair);
    assert.equal(tLoop.at(-1), 'inspector.batchDownloadPartial:{"saved":"1","failed":"1"}');
    loopMode = 'allFail';
    await hLoop.downloadBatch(batchPair);
    assert.equal(tLoop.at(-1), 'inspector.downloadFailed:{"error":"loop-err"}');
    loopMode = 'allFailNoMsg';
    await hLoop.downloadBatch(batchPair);
    assert.equal(tLoop.at(-1), 'inspector.downloadFailed:{"error":"unknown"}');
    loopMode = 'throw';
    await hLoop.downloadBatch(batchPair);
    assert.equal(tLoop.at(-1), 'inspector.downloadFailed:{"error":"raw-loop-err"}');
    loopMode = 'cancel';
    const lenBeforeLoopCancel = tLoop.length;
    await hLoop.downloadBatch(batchPair);
    assert.equal(tLoop.length, lenBeforeLoopCancel);

    // 6d. saveFilesBatch all-fail(no error) & saveFilesBatch throw string & shareFiles throw string & no-gateway sourcePath transfer item
    let batchMode6d = 'noErr';
    const noGwSaves = [];
    const { state: sNoGw, toasts: tNoGw, helper: hNoGw } = makeHelper({
      desktopApi: {
        saveFile: async (o) => { noGwSaves.push(o); return { success: true }; },
        saveFilesBatch: async () => {
          if (batchMode6d === 'throwStr') throw 'batch-str';
          return { success: false, savedCount: 0, failedCount: 2 };
        },
        shareFiles: async () => { throw 'share-str'; },
      },
    });
    sNoGw.gatewayUrl = '';
    await hNoGw.downloadMedia({ path: '/local/single.txt' });
    assert.equal(noGwSaves.at(-1)?.sourcePath, '/local/single.txt');
    assert.equal(noGwSaves.at(-1)?.content, '');
    await hNoGw.downloadBatch([
      { path: '/local/only1.txt', gatewayId: 'gw-local' },
      { path: '/local/only2.txt' },
    ]);
    assert.equal(tNoGw.at(-1), 'inspector.downloadFailed:{"error":"unknown"}');
    batchMode6d = 'throwStr';
    await hNoGw.downloadBatch([{ path: '/local/only1.txt' }, { path: '/local/only2.txt' }]);
    assert.equal(tNoGw.at(-1), 'inspector.downloadFailed:{"error":"batch-str"}');
    await hNoGw.shareItems([{ path: '/out/a.png', src: 'data:image/png;base64,AA==' }]);
    assert.equal(tNoGw.at(-1), 'inspector.shareFailed:{"error":"share-str"}');
  } finally {
    globalThis.setTimeout = origSetTimeout;
    console.warn = origWarn6;
    globalThis.document = prevDoc6;
    if (globalThis.URL) {
      globalThis.URL.createObjectURL = prevCreateUrl;
      globalThis.URL.revokeObjectURL = prevRevokeUrl;
    }
  }
});
