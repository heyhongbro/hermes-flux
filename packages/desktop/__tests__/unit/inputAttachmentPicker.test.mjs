import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInputAttachmentsFromFiles,
  MAX_FILE_SIZE,
  MAX_IMAGE_SIZE,
  openBrowserAttachmentPicker,
  readFileAsDataUrlStrict,
} from '../../dist/renderer/events/inputAttachmentPicker.mjs';

test('inputAttachmentPicker: 50MB 文件懒加载暂存 rawFile、图片 10MB 拦截与 0 字节及错误读取语义', async () => {
  const prevFR = globalThis.FileReader;
  try {
    globalThis.FileReader = undefined;
    await assert.rejects(
      () => readFileAsDataUrlStrict({ name: 'a.txt', type: 'text/plain', size: 4 }),
      /FileReader is unavailable/,
    );

    globalThis.FileReader = class MockReader {
      readAsDataURL(file) {
        if (file.failWithError) {
          this.error = new Error('custom read boom');
          this.onerror();
          return;
        }
        if (file.fail) {
          this.onerror();
          return;
        }
        if (file.nonStringResult) {
          this.result = new ArrayBuffer(2);
          this.onload();
          return;
        }
        if (file.bareDataEmpty) {
          this.result = 'data:';
          this.onload();
          return;
        }
        if (file.size === 0) {
          this.result = `data:${file.type || 'text/plain'};base64,`;
          this.onload();
          return;
        }
        this.result = `data:${file.type || 'application/octet-stream'};base64,QUJD`;
        this.onload();
      }
    };

    const zeroRes = await readFileAsDataUrlStrict({ name: 'empty.txt', type: '', size: 0, bareDataEmpty: true });
    assert.equal(zeroRes, 'data:application/octet-stream;base64,');
    const zeroTypedBare = await readFileAsDataUrlStrict({ name: 'empty.csv', type: 'text/csv', size: 0, bareDataEmpty: true });
    assert.equal(zeroTypedBare, 'data:text/csv;base64,');
    const zeroFull = await readFileAsDataUrlStrict({ name: 'empty2.txt', type: 'text/plain', size: 0 });
    assert.equal(zeroFull, 'data:text/plain;base64,');
    await assert.rejects(
      () => readFileAsDataUrlStrict({ name: 'nonstring.bin', type: 'application/octet-stream', size: 4, nonStringResult: true }),
      /Failed to read file data/,
    );
    await assert.rejects(
      () => readFileAsDataUrlStrict({ name: 'err.bin', type: 'application/octet-stream', size: 12, failWithError: true }),
      /custom read boom/,
    );
    await assert.rejects(
      () => readFileAsDataUrlStrict({ name: 'bad.bin', type: 'application/octet-stream', size: 12, fail: true }),
      /Failed to read file/,
    );

    let imgWarnCount = 0;
    let fileWarnCount = 0;
    const files = [
      { name: 'img-big-1.png', type: 'image/png', size: MAX_IMAGE_SIZE + 1 },
      { name: 'img-big-2.jpg', type: 'image/jpeg', size: MAX_IMAGE_SIZE + 5 },
      { name: 'ok.png', type: 'image/png', size: 1024 },
      { name: 'huge-doc.pdf', type: 'application/pdf', size: MAX_FILE_SIZE + 1 },
      { name: 'huge-zip.zip', type: 'application/zip', size: MAX_FILE_SIZE + 10 },
      { name: 'mobile-12mb.pdf', type: 'application/pdf', size: 12 * 1024 * 1024, fail: true },
      { name: 'report-50mb.bin', type: 'application/octet-stream', size: MAX_FILE_SIZE },
    ];

    const picked = await buildInputAttachmentsFromFiles(
      files,
      [],
      () => { imgWarnCount += 1; },
      () => { fileWarnCount += 1; },
    );

    assert.equal(imgWarnCount, 1, '同批次多张超限图片仅提示一次');
    assert.equal(fileWarnCount, 1, '同批次多个超 50MB 文件仅提示一次');
    assert.equal(picked.length, 3);
    assert.equal(picked[0].name, 'ok.png');
    assert.ok(picked[0].previewUrl?.startsWith('data:image/png;base64,'));
    assert.ok(picked[0].rawFile);
    assert.equal(picked[1].name, 'mobile-12mb.pdf');
    assert.equal(picked[1].type, 'pdf');
    assert.equal(picked[1].contentBase64, undefined, '非图片拾取阶段不得预读 Base64');
    assert.equal(picked[1].rawFile, files[5], '12MB 文件必须保留 rawFile 待发送时流式读取');
    assert.equal(picked[2].name, 'report-50mb.bin');
    assert.equal(picked[2].sizeBytes, MAX_FILE_SIZE);
    assert.equal(picked[2].rawFile, files[6]);
  } finally {
    globalThis.FileReader = prevFR;
  }
});

test('openBrowserAttachmentPicker: 清理残留选择器并在移除 DOM 前完成 File[] 快照', () => {
  const prevDoc = globalThis.document;
  try {
    const stale = { parentNode: null };
    stale.parentNode = { removed: [], removeChild(el) { this.removed.push(el); } };
    const appended = [];
    const createdInputs = [];
    const body = {
      querySelectorAll() {
        return [stale];
      },
      appendChild(el) {
        el.parentNode = body;
        appended.push(el);
      },
      removeChild(el) {
        // 模拟部分 Chromium/WebView 卸载节点后清空 live FileList
        el.files = [];
        el.parentNode = null;
      },
    };
    globalThis.document = {
      body,
      createElement() {
        const inp = {
          style: {},
          attrs: {},
          files: [{ name: 'a.bin', size: 12 * 1024 * 1024 }, { name: 'b.txt', size: 100 }],
          setAttribute(k, v) { this.attrs[k] = v; },
          click() {},
        };
        createdInputs.push(inp);
        return inp;
      },
    };

    let delivered = [];
    openBrowserAttachmentPicker((picked) => {
      delivered = picked;
    });
    assert.equal(stale.parentNode.removed.length, 1, '打开新选择器前必须清掉遗留 DOM 节点');
    assert.equal(createdInputs[0].attrs['data-flux-attachment-picker'], 'true');
    assert.equal(appended.length, 1);

    createdInputs[0].onchange();
    assert.equal(createdInputs[0].parentNode, null);
    assert.deepEqual(
      delivered.map((f) => f.name),
      ['a.bin', 'b.txt'],
      '即使 removeChild 清空了 live FileList，回调仍必须拿到完整文件快照',
    );

    // 无 querySelectorAll / stale 无 parentNode / 无 setAttribute / onchange files 为 null 边界
    body.querySelectorAll = undefined;
    const prevCreate = globalThis.document.createElement;
    globalThis.document.createElement = () => {
      const inp = { style: {}, files: null, click() {} };
      createdInputs.push(inp);
      return inp;
    };
    let nullDelivered = 0;
    openBrowserAttachmentPicker(() => { nullDelivered += 1; });
    createdInputs[createdInputs.length - 1].onchange();
    assert.equal(nullDelivered, 0);

    body.querySelectorAll = () => [{ parentNode: null }];
    globalThis.document.createElement = prevCreate;
    openBrowserAttachmentPicker(() => {});
    createdInputs[createdInputs.length - 1].oncancel();
  } finally {
    globalThis.document = prevDoc;
  }
});
