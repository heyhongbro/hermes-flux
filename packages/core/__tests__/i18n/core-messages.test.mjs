import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_LANGS,
  CORE_EN,
  CORE_MESSAGES,
  CORE_ZH,
  coreT,
  getCoreLocale,
  setCoreLocale,
} from '../../dist/index.js';

function placeholders(str) {
  return [...str.matchAll(/\{([\w.-]+)\}/g)].map((m) => m[1]).sort();
}

test('CORE_MESSAGES covers all 17 languages with exact key and placeholder parity', () => {
  const baseKeys = Object.keys(CORE_ZH).sort();
  assert.deepEqual(Object.keys(CORE_EN).sort(), baseKeys);
  assert.equal(APP_LANGS.length, 17);

  for (const lang of APP_LANGS) {
    const dict = CORE_MESSAGES[lang];
    assert.ok(dict, `Missing core message dict for ${lang}`);
    assert.deepEqual(Object.keys(dict).sort(), baseKeys, `Key mismatch in coreMessages for ${lang}`);
    for (const key of baseKeys) {
      const value = dict[key];
      assert.ok(typeof value === 'string' && value.trim().length > 0, `Empty value for ${lang}.${key}`);
      assert.deepEqual(
        placeholders(value),
        placeholders(CORE_ZH[key]),
        `Placeholder mismatch for ${lang}.${key}: "${value}" vs "${CORE_ZH[key]}"`,
      );
    }
  }
});

test('setCoreLocale and coreT interpolate parameters and respect explicit lang override', () => {
  const prev = getCoreLocale();
  try {
    assert.equal(setCoreLocale('en-US'), 'en');
    assert.equal(coreT('gateway.httpError', { status: 502 }), 'Server returned HTTP 502');
    assert.equal(coreT('file.cannotReadSource', undefined, 'ja'), 'ローカルのソースファイルを読み取れません');
    assert.equal(coreT('gateway.authRequired', undefined, 'ar'), 'يتطلب هذا الـ Gateway اسم مستخدم وكلمة مرور');
    assert.equal(setCoreLocale('unsupported-xyz'), 'en');
    assert.equal(getCoreLocale(), 'en');
  } finally {
    setCoreLocale(prev);
  }
});
