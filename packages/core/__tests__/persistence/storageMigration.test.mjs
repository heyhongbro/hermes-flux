import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CORRUPT_GATEWAYS_BACKUP_KEY,
  CURRENT_STORAGE_SCHEMA_VERSION,
  FORBIDDEN_SECRET_STORAGE_KEYS,
  LEGACY_KEY_RENAMES,
  STORAGE_SCHEMA_VERSION_KEY,
  captureDurableStateSnapshot,
  readStorageSchemaVersion,
  runStorageMigrations,
} from '../../dist/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_FIXTURE_PATH = path.resolve(HERE, '../fixtures/storage/v0.1.0-golden.json');

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

test('v0.1.0 golden snapshot migrates 0 -> 2 losslessly without leaking plaintext secrets', () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN_FIXTURE_PATH, 'utf8'));
  const storage = createMemoryStorage(golden);

  let capturedBackup = null;
  const report = runStorageMigrations(storage, {
    now: () => '2026-12-03T16:40:00Z',
    onBackupSnapshot: (snapshot) => {
      capturedBackup = snapshot;
    },
  });

  assert.equal(report.status, 'migrated');
  assert.equal(report.fromVersion, 0);
  assert.equal(report.toVersion, CURRENT_STORAGE_SCHEMA_VERSION);
  assert.deepEqual(report.appliedSteps, [
    'v0->v1:copy-legacy-aliases',
    'v1->v2:validate-gateway-registry',
  ]);
  assert.equal(report.backupCreated, true);
  assert.ok(capturedBackup);
  assert.equal(capturedBackup.schemaVersion, 0);
  assert.equal(capturedBackup.createdAt, '2026-12-03T16:40:00Z');

  // 明文口令绝不能出现在备份快照中
  for (const forbidden of FORBIDDEN_SECRET_STORAGE_KEYS) {
    assert.equal(Object.prototype.hasOwnProperty.call(capturedBackup.entries, forbidden), false);
  }

  // 所有 legacy hermes_aura_* 键均无损复制到 hermes_flux_*，且原键保留
  for (const [legacyKey, canonicalKey] of LEGACY_KEY_RENAMES) {
    assert.equal(storage.getItem(canonicalKey), golden[legacyKey]);
    assert.equal(storage.getItem(legacyKey), golden[legacyKey]);
  }
  assert.equal(storage.getItem(STORAGE_SCHEMA_VERSION_KEY), String(CURRENT_STORAGE_SCHEMA_VERSION));

  // 二次执行幂等返回 up-to-date
  const second = runStorageMigrations(storage);
  assert.equal(second.status, 'up-to-date');
  assert.equal(second.backupCreated, false);
});

test('runStorageMigrations guards downgrades non-destructively and handles corrupt gateway registries', () => {
  const futureStorage = createMemoryStorage({
    [STORAGE_SCHEMA_VERSION_KEY]: '99',
    hermes_flux_theme: 'light',
  });
  const downgrade = runStorageMigrations(futureStorage);
  assert.equal(downgrade.status, 'downgrade-detected');
  assert.equal(downgrade.fromVersion, 99);
  assert.equal(futureStorage.getItem('hermes_flux_theme'), 'light');
  assert.equal(futureStorage.getItem(STORAGE_SCHEMA_VERSION_KEY), '99');

  const corruptJsonStorage = createMemoryStorage({
    [STORAGE_SCHEMA_VERSION_KEY]: '1',
    hermes_flux_gateways_v1: '{broken-json',
  });
  const corruptRes = runStorageMigrations(corruptJsonStorage);
  assert.equal(corruptRes.status, 'migrated');
  assert.equal(corruptJsonStorage.getItem(CORRUPT_GATEWAYS_BACKUP_KEY), '{broken-json');

  const nonArrayStorage = createMemoryStorage({
    [STORAGE_SCHEMA_VERSION_KEY]: '1',
    hermes_flux_gateways_v1: '{"not":"array"}',
  });
  runStorageMigrations(nonArrayStorage);
  assert.equal(nonArrayStorage.getItem(CORRUPT_GATEWAYS_BACKUP_KEY), '{"not":"array"}');
});

test('storageMigration degrades gracefully on null storage, backup errors, and write failures', () => {
  assert.equal(runStorageMigrations(null).status, 'degraded');
  assert.equal(runStorageMigrations(undefined).status, 'degraded');

  // 已有 canonical 值时不覆盖，且 backup 抛错不阻断迁移
  const keepCanonical = createMemoryStorage({
    hermes_aura_theme: 'dark',
    hermes_flux_theme: 'light',
  });
  const res = runStorageMigrations(keepCanonical, {
    onBackupSnapshot: () => {
      throw new Error('disk full');
    },
  });
  assert.equal(res.status, 'migrated');
  assert.equal(res.backupCreated, false);
  assert.equal(keepCanonical.getItem('hermes_flux_theme'), 'light');

  // readStorageSchemaVersion 容忍非法值与抛错
  assert.equal(readStorageSchemaVersion(createMemoryStorage({ [STORAGE_SCHEMA_VERSION_KEY]: 'abc' })), 0);
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  assert.equal(readStorageSchemaVersion(throwingStorage), 0);
  assert.deepEqual(captureDurableStateSnapshot(throwingStorage, { now: () => 't' }), {
    schemaVersion: 0,
    createdAt: 't',
    entries: {},
  });
  assert.equal(runStorageMigrations(throwingStorage).status, 'degraded');
});
