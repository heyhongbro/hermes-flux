/**
 * TurnAttachmentUploader 独立单元变异测试
 * (packages/desktop/__tests__/unit/turnAttachmentUploader.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadTurnAttachments } from '../../dist/renderer/services/turnAttachmentUploader.mjs';

test('uploadTurnAttachments: 空清单、图片/文件全分支、refText 裁剪与 abort 早退全覆盖', async () => {
  // 1. 空附件直接返回 ok 且不触发 RPC
  let rpcCount = 0;
  const emptyRes = await uploadTurnAttachments({
    attachments: [],
    client: {
      call: async () => {
        rpcCount += 1;
        return {};
      },
    },
    liveId: 'live-empty',
    shouldAbort: () => false,
  });
  assert.deepEqual(emptyRes, { status: 'ok', manifestAttachments: [] });
  assert.equal(rpcCount, 0);

  // 2. 首循环即 abort
  const preAbortRes = await uploadTurnAttachments({
    attachments: [{ id: 'a0', name: 'a.png', type: 'image', previewUrl: 'data:image/png;base64,QUJD' }],
    client: { call: async () => ({}) },
    liveId: 'live-abort-0',
    shouldAbort: () => true,
  });
  assert.deepEqual(preAbortRes, { status: 'aborted' });

  // 3. 图片：已带 data: previewUrl 时即使有 rawFile 也不重读、profile 透传、边界 commaIdx===0、sizeBytes 与 label 保留
  const calls = [];
  let readCalls = 0;
  let uploadedCount = 0;
  const imgMixed = await uploadTurnAttachments({
    attachments: [
      {
        id: 'img-1',
        name: 'shot.png',
        label: 'ShotLabel',
        type: 'image',
        previewUrl: 'data:image/png;base64,QUJDREV=',
        sizeBytes: 0, // typeof sizeBytes === 'number' (0) 仍须保留
        rawFile: { name: 'shot.png' },
      },
      {
        id: 'file-path',
        name: 'local.pdf',
        type: 'pdf',
        filePath: '/tmp/local.pdf',
      },
      {
        id: 'file-bare-b64',
        name: 'bare.txt',
        type: 'file',
        contentBase64: 'SGVsbG8=',
      },
      {
        id: 'file-data-url',
        name: 'prefixed.txt',
        type: 'file',
        contentBase64: 'data:text/plain;base64,V29ybGQ=',
      },
    ],
    client: {
      call: async (method, params) => {
        calls.push({ method, params });
        if (method === 'file.attach' && params.name === 'local.pdf') {
          return { attached: true, ref_text: '  @file:attachments/local.pdf  ' };
        }
        if (method === 'file.attach' && params.name === 'bare.txt') {
          return { attached: true, ref_text: '   ' };
        }
        return { attached: true };
      },
    },
    liveId: 'live-mix',
    profile: 'coder',
    shouldAbort: () => false,
    onFileUploaded: () => { uploadedCount += 1; },
    readFileAsDataUrl: async () => {
      readCalls += 1;
      return 'data:image/png;base64,NEVER';
    },
  });

  assert.equal(readCalls, 0, '已有 data: previewUrl 时不得再读取 rawFile');
  assert.equal(uploadedCount, 4);
  assert.equal(imgMixed.status, 'ok');
  assert.equal(calls[0].method, 'image.attach_bytes');
  assert.equal(calls[0].params.profile, 'coder');
  assert.equal(calls[0].params.content_base64, 'QUJDREV=');
  assert.equal(imgMixed.manifestAttachments[0].previewUrl, 'data:image/png;base64,QUJDREV=');
  assert.equal(imgMixed.manifestAttachments[0].sizeBytes, 0);
  assert.equal(imgMixed.manifestAttachments[0].label, 'ShotLabel');

  assert.equal(calls[1].params.path, '/tmp/local.pdf');
  assert.equal('data_url' in calls[1].params, false);
  assert.equal(imgMixed.manifestAttachments[1].refText, '@file:attachments/local.pdf');
  assert.equal('sizeBytes' in imgMixed.manifestAttachments[1], false);

  assert.equal(calls[2].params.data_url, 'data:application/octet-stream;base64,SGVsbG8=');
  assert.equal('refText' in imgMixed.manifestAttachments[2], false);
  assert.equal(calls[3].params.data_url, 'data:text/plain;base64,V29ybGQ=');

  // 4. 图片 attached === false（有 message 与无 message 回退）
  const imgRejectCustom = await uploadTurnAttachments({
    attachments: [{ id: 'ir1', name: 'bad.png', type: 'image', previewUrl: 'data:image/png;base64,QQ==' }],
    client: { call: async () => ({ attached: false, message: 'Too blurry' }) },
    liveId: 'live-img-rej',
    shouldAbort: () => false,
  });
  assert.equal(imgRejectCustom.status, 'failed');
  assert.match(String(imgRejectCustom.error), /Too blurry/);

  const imgRejectFallback = await uploadTurnAttachments({
    attachments: [{ id: 'ir2', name: 'bad2.png', type: 'image', previewUrl: 'data:image/png;base64,QQ==' }],
    client: { call: async () => ({ attached: false, message: '' }) },
    liveId: 'live-img-rej2',
    shouldAbort: () => false,
  });
  assert.equal(imgRejectFallback.status, 'failed');
  assert.match(String(imgRejectFallback.error), /Gateway rejected image attachment/);

  // 5. rawFile 读取完成后、RPC 完成后的分段 abort 拦截（image 与 file）
  let abortFlag = false;
  const imgAbortAfterRead = await uploadTurnAttachments({
    attachments: [{ id: 'ia1', name: 'big.png', type: 'image', rawFile: { name: 'big.png' } }],
    client: { call: async () => ({ attached: true }) },
    liveId: 'live-ia',
    shouldAbort: () => abortFlag,
    readFileAsDataUrl: async () => {
      abortFlag = true;
      return 'data:image/png;base64,QQ==';
    },
  });
  assert.deepEqual(imgAbortAfterRead, { status: 'aborted' });

  abortFlag = false;
  const fileAbortAfterRead = await uploadTurnAttachments({
    attachments: [{ id: 'fa1', name: 'big.bin', type: 'file', rawFile: { name: 'big.bin' } }],
    client: { call: async () => ({ attached: true }) },
    liveId: 'live-fa',
    shouldAbort: () => abortFlag,
    readFileAsDataUrl: async () => {
      abortFlag = true;
      return 'data:application/octet-stream;base64,QQ==';
    },
  });
  assert.deepEqual(fileAbortAfterRead, { status: 'aborted' });

  abortFlag = false;
  const fileAbortAfterRpc = await uploadTurnAttachments({
    attachments: [{ id: 'fa2', name: 'rpc.bin', type: 'file', contentBase64: 'QQ==' }],
    client: {
      call: async () => {
        abortFlag = true;
        return { attached: true };
      },
    },
    liveId: 'live-fa2',
    shouldAbort: () => abortFlag,
  });
  assert.deepEqual(fileAbortAfterRpc, { status: 'aborted' });
});
