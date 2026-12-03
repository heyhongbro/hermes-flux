import test from 'node:test';
import assert from 'node:assert/strict';
import { buildStoreZip, crc32 } from '../../../../scripts/lib/zip-store.mjs';
import { createInitialState } from '../../dist/renderer/state/appState.mjs';
import { createFileViewerTransferHelper } from '../../dist/renderer/services/fileViewerTransfer.mjs';

test('buildStoreZip: 生成标准 PKZIP (STORE + UTF-8 + CRC32 + 重名去重)', () => {
  const txtData = Buffer.from('hello hermes deliverables', 'utf8');
  const binData = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const zip = buildStoreZip([
    { name: 'C:\\tmp\\中文报告.txt', data: txtData },
    { name: '中文报告.txt', data: Buffer.from('second', 'utf8') },
    { name: 'cover.png', data: binData },
  ]);

  // Local file header magic PK\x03\x04
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  // UTF-8 flag 0x0800
  assert.equal(zip.readUInt16LE(6), 0x0800);
  // CRC-32 matches first entry
  assert.equal(zip.readUInt32LE(14), crc32(txtData));
  // EOCD signature PK\x05\x06 at tail
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  // Total entries = 3
  assert.equal(zip.readUInt16LE(zip.length - 12), 3);
  // Deduplicated second entry name present
  assert.ok(zip.includes(Buffer.from('中文报告-2.txt', 'utf8')));
});

test('fileViewerTransfer.downloadBatch: 仅存在 saveFile (无 saveFilesBatch) 时逐项保存并精准提示', async () => {
  const state = createInitialState({ platform: 'win32' });
  const toasts = [];
  const saved = [];
  let mode = 'ok';
  const helper = createFileViewerTransferHelper({
    getState: () => state,
    getDesktopApi: () => ({
      saveFile: async (o) => {
        saved.push(o.fileName);
        if (mode === 'partial' && o.fileName === 'b.png') return { success: false, error: 'denied' };
        if (mode === 'throw' && o.fileName === 'b.png') throw new Error('io err');
        if (mode === 'cancel') return { success: false, canceled: true };
        return { success: true, filePath: `/dl/${o.fileName}` };
      },
    }),
    resolveFocusedGatewayUrl: () => '',
    resolveOriginGatewayUrl: () => '',
    readEffectiveProfile: () => 'default',
    t: (k, v) => (v ? `${k}:${JSON.stringify(v)}` : k),
    showToast: (m) => toasts.push(m),
  });

  const items = [
    { path: '/out/a.png', src: 'data:image/png;base64,AA==', name: 'a.png' },
    { path: '/out/b.png', src: 'data:image/png;base64,BB==', name: 'b.png' },
  ];
  await helper.downloadBatch(items);
  assert.deepEqual(saved, ['a.png', 'b.png']);
  assert.ok(toasts.at(-1)?.includes('inspector.batchDownloadDone'));

  mode = 'partial';
  await helper.downloadBatch(items);
  assert.ok(toasts.at(-1)?.includes('inspector.batchDownloadPartial'));

  mode = 'throw';
  await helper.downloadBatch(items);
  assert.ok(toasts.at(-1)?.includes('inspector.batchDownloadPartial'));

  mode = 'cancel';
  const countBeforeCancel = toasts.length;
  await helper.downloadBatch(items);
  assert.equal(toasts.length, countBeforeCancel);
});
