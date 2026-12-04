import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FOLLOW_UP_MODE,
  FOLLOW_UP_MODES,
  FOLLOW_UP_MODE_STORAGE_KEY,
  loadFollowUpMode,
  resolveFollowUpMode,
  saveFollowUpMode,
} from '../dist/index.js';

test('followUpMode token：默认值、白名单收敛与 localStorage 读写降级', async (t) => {
  await t.test('默认值为 steer，非法输入一律回落 steer', () => {
    assert.deepEqual(FOLLOW_UP_MODES, ['steer', 'queue']);
    assert.equal(DEFAULT_FOLLOW_UP_MODE, 'steer');
    assert.equal(resolveFollowUpMode('steer'), 'steer');
    assert.equal(resolveFollowUpMode('queue'), 'queue');
    assert.equal(resolveFollowUpMode('invalid'), 'steer');
    assert.equal(resolveFollowUpMode(''), 'steer');
    assert.equal(resolveFollowUpMode(null), 'steer');
    assert.equal(resolveFollowUpMode(undefined), 'steer');
  });

  await t.test('localStorage 读写与异常降级', () => {
    const prevStorage = globalThis.localStorage;
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    };
    try {
      assert.equal(loadFollowUpMode(), 'steer');
      saveFollowUpMode('queue');
      assert.equal(store.get(FOLLOW_UP_MODE_STORAGE_KEY), 'queue');
      assert.equal(loadFollowUpMode(), 'queue');

      globalThis.localStorage = {
        getItem: () => { throw new Error('denied'); },
        setItem: () => { throw new Error('denied'); },
      };
      assert.equal(loadFollowUpMode(), 'steer');
      assert.doesNotThrow(() => saveFollowUpMode('queue'));
    } finally {
      if (prevStorage === undefined) {
        delete globalThis.localStorage;
      } else {
        globalThis.localStorage = prevStorage;
      }
    }
  });
});
