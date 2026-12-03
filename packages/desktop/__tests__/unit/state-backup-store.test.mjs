import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createStateBackupStore } from '../../dist/main/stateBackupStore.mjs';

test('createStateBackupStore writes atomic snapshots, strips secrets, rotates old backups, and degrades on errors', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-backup-store-'));
  const backupDir = path.join(tmpDir, 'backups');
  let tick = 1000;

  try {
    const store = createStateBackupStore({
      backupDir,
      maxBackups: 2,
      now: () => {
        tick += 10;
        return tick;
      },
    });

    assert.deepEqual(store.listBackups(), []);

    // 非法快照拒绝
    assert.equal(store.saveSnapshot(null), false);
    assert.equal(
      store.saveSnapshot({ schemaVersion: -1, createdAt: 't', entries: {} }),
      false,
    );
    assert.equal(
      store.saveSnapshot({ schemaVersion: 0, createdAt: 't', entries: [] }),
      false,
    );

    // 写入并剔除明文口令
    assert.equal(
      store.saveSnapshot({
        schemaVersion: 0,
        createdAt: '2026-12-03T10:00:00Z',
        entries: {
          hermes_flux_theme: 'dark',
          hermes_flux_password: 'SECRET_1',
          hermes_aura_password: 'SECRET_2',
        },
      }),
      true,
    );
    assert.equal(
      store.saveSnapshot({
        schemaVersion: 1,
        createdAt: '2026-12-03T10:01:00Z',
        entries: { hermes_flux_theme: 'light' },
      }),
      true,
    );
    assert.equal(
      store.saveSnapshot({
        schemaVersion: 2,
        createdAt: '2026-12-03T10:02:00Z',
        entries: { hermes_flux_lang: 'zh' },
      }),
      true,
    );

    const files = store.listBackups();
    assert.equal(files.length, 2);
    const newestContent = JSON.parse(fs.readFileSync(path.join(backupDir, files[0]), 'utf8'));
    assert.equal(newestContent.schemaVersion, 2);

    // 确认首个写入里绝不含明文口令
    const storeSingle = createStateBackupStore({ backupDir: path.join(tmpDir, 'single'), now: () => 5000 });
    assert.equal(
      storeSingle.saveSnapshot({
        schemaVersion: 0,
        createdAt: '2026-12-03T10:00:00Z',
        entries: {
          hermes_flux_theme: 'dark',
          hermes_flux_password: 'SECRET_1',
          hermes_aura_password: 'SECRET_2',
        },
      }),
      true,
    );
    const singleFiles = storeSingle.listBackups();
    const singleRaw = fs.readFileSync(path.join(tmpDir, 'single', singleFiles[0]), 'utf8');
    assert.equal(singleRaw.includes('SECRET_1'), false);
    assert.equal(singleRaw.includes('SECRET_2'), false);
    assert.equal(singleRaw.includes('hermes_flux_theme'), true);

    // 当 backupDir 是已存在的文件而非目录时，安全降级返回 false / []
    const fileAsDir = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(fileAsDir, 'x', 'utf8');
    const brokenStore = createStateBackupStore({ backupDir: fileAsDir });
    assert.equal(
      brokenStore.saveSnapshot({ schemaVersion: 0, createdAt: 't', entries: { a: '1' } }),
      false,
    );
    assert.deepEqual(brokenStore.listBackups(), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
