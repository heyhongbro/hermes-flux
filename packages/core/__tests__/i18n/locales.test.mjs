import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_LANGS,
  SUPPORTED_LANGUAGES,
  LOCALE_ENDONYMS,
  RTL_LOCALES,
  normalizeLocaleToken,
  parsePosixLocaleEnv,
  resolveSupportedLang,
  matchSystemLocale,
  resolveInitialLang,
  toBcp47Locale,
  localeToAppLang,
  getLanguageEndonym,
  isRtlLocale,
  toUpdateLocale,
} from '../../dist/i18n/locales.js';

const EXPECTED_IDS = [
  'en', 'zh', 'zh-hant', 'ja', 'ko', 'es', 'fr', 'de',
  'pt', 'ru', 'it', 'tr', 'uk', 'ar', 'hu', 'af', 'ga',
];

test('SUPPORTED_LANGUAGES exposes exactly the 17 upstream-aligned languages with unique ids/bcp47 and endonyms', () => {
  assert.deepEqual([...APP_LANGS], EXPECTED_IDS);
  assert.equal(SUPPORTED_LANGUAGES.length, 17);
  assert.equal(new Set(SUPPORTED_LANGUAGES.map((l) => l.id)).size, 17);
  assert.equal(new Set(SUPPORTED_LANGUAGES.map((l) => l.bcp47)).size, 17);
  for (const meta of SUPPORTED_LANGUAGES) {
    assert.ok(meta.endonym.trim().length > 0, meta.id);
    assert.equal(LOCALE_ENDONYMS[meta.id], meta.endonym);
    assert.equal(meta.rtl, meta.id === 'ar', `rtl flag for ${meta.id}`);
    assert.equal(RTL_LOCALES.has(meta.id), meta.id === 'ar');
    assert.equal(RTL_LOCALES.has(meta.bcp47), meta.id === 'ar');
  }
});

test('normalizeLocaleToken strips POSIX encodings/modifiers and ignores C/POSIX/empty values', () => {
  assert.equal(normalizeLocaleToken('ja_JP.UTF-8'), 'ja-jp');
  assert.equal(normalizeLocaleToken('de_DE.utf8@euro'), 'de-de');
  assert.equal(normalizeLocaleToken('  fr_FR  '), 'fr-fr');
  assert.equal(normalizeLocaleToken('zh_Hant_TW.UTF-8'), 'zh-hant-tw');
  assert.equal(normalizeLocaleToken('C'), '');
  assert.equal(normalizeLocaleToken('C.UTF-8'), '');
  assert.equal(normalizeLocaleToken('POSIX'), '');
  assert.equal(normalizeLocaleToken(''), '');
  assert.equal(normalizeLocaleToken(null), '');
  assert.equal(normalizeLocaleToken(undefined), '');
});

test('parsePosixLocaleEnv parses LC_ALL, LC_MESSAGES, colon-delimited LANGUAGE, and LANG', () => {
  assert.deepEqual(
    parsePosixLocaleEnv({
      LC_ALL: 'ja_JP.UTF-8',
      LC_MESSAGES: 'fr_FR.UTF-8',
      LANGUAGE: 'uk:ru:en',
      LANG: 'de_DE.UTF-8',
    }),
    ['ja_JP.UTF-8', 'fr_FR.UTF-8', 'uk', 'ru', 'en', 'de_DE.UTF-8'],
  );
  assert.deepEqual(
    parsePosixLocaleEnv({
      LC_ALL: 'C.UTF-8',
      LANGUAGE: 'zh_TW:zh_CN:en',
      LANG: 'POSIX',
    }),
    ['zh_TW', 'zh_CN', 'en'],
  );
  assert.deepEqual(parsePosixLocaleEnv({}), []);
  assert.deepEqual(parsePosixLocaleEnv(undefined), []);
});

test('resolveSupportedLang maps exact codes, BCP-47, Traditional/Simplified Chinese, regional variants, and aliases', () => {
  // Exact AppLang and BCP-47 (case-insensitive)
  for (const meta of SUPPORTED_LANGUAGES) {
    assert.equal(resolveSupportedLang(meta.id), meta.id);
    assert.equal(resolveSupportedLang(meta.id.toUpperCase()), meta.id);
    assert.equal(resolveSupportedLang(meta.bcp47), meta.id);
    assert.equal(resolveSupportedLang(meta.bcp47.toLowerCase()), meta.id);
  }

  // Traditional vs Simplified Chinese disambiguation
  for (const trad of [
    'zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-HK',
    'zh-Hant-TW', 'zh-Hant-MO', 'zh_TW.UTF-8', 'traditional-chinese', 'traditional_chinese',
  ]) {
    assert.equal(resolveSupportedLang(trad), 'zh-hant', trad);
  }
  for (const simp of [
    'zh', 'zh-CN', 'zh-SG', 'zh-Hans', 'zh-Hans-CN',
    'zh-Hans-SG', 'zh-Hans-HK', 'zh_CN.UTF-8', 'chinese', 'mandarin',
  ]) {
    assert.equal(resolveSupportedLang(simp), 'zh', simp);
  }

  // Regional variants & aliases for all 17 languages
  const pairs = [
    ['en-GB', 'en'], ['en-AU', 'en'], ['english', 'en'],
    ['ja-JP', 'ja'], ['jp', 'ja'], ['japanese', 'ja'],
    ['ko-KR', 'ko'], ['korean', 'ko'],
    ['es-MX', 'es'], ['es-419', 'es'], ['es-AR', 'es'], ['spanish', 'es'],
    ['fr-CA', 'fr'], ['fr-CH', 'fr'], ['fr-BE', 'fr'], ['french', 'fr'],
    ['de-AT', 'de'], ['de-CH', 'de'], ['german', 'de'],
    ['pt-BR', 'pt'], ['pt-PT', 'pt'], ['portuguese', 'pt'],
    ['ru-RU', 'ru'], ['ru-KZ', 'ru'], ['russian', 'ru'],
    ['it-CH', 'it'], ['italian', 'it'],
    ['tr-TR', 'tr'], ['turkish', 'tr'],
    ['uk-UA', 'uk'], ['ua', 'uk'], ['ukrainian', 'uk'],
    ['ar-EG', 'ar'], ['ar-AE', 'ar'], ['ar-MA', 'ar'], ['arabic', 'ar'],
    ['hu-HU', 'hu'], ['hungarian', 'hu'],
    ['af-ZA', 'af'], ['afrikaans', 'af'],
    ['ga-IE', 'ga'], ['irish', 'ga'],
  ];
  for (const [input, expected] of pairs) {
    assert.equal(resolveSupportedLang(input), expected, `${input} -> ${expected}`);
  }

  // Unknown, empty, and prototype-pollution probes must return null
  for (const bad of ['th-TH', 'vi-VN', 'pl-PL', '', '   ', 'C', 'C.UTF-8', 'POSIX', null, undefined, '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(resolveSupportedLang(bad), null, String(bad));
  }
});

test('matchSystemLocale and resolveInitialLang prioritize saved preference, then first supported candidate, else en', () => {
  assert.equal(matchSystemLocale(['ja-JP', 'en-US']), 'ja');
  assert.equal(matchSystemLocale(['th-TH', 'ja-JP']), 'ja');
  assert.equal(matchSystemLocale(['th-TH', 'vi-VN']), 'en');
  assert.equal(matchSystemLocale(['C.UTF-8', 'zh_HK.UTF-8']), 'zh-hant');
  assert.equal(matchSystemLocale([]), 'en');
  assert.equal(matchSystemLocale(null), 'en');
  assert.equal(matchSystemLocale('fr_FR.UTF-8'), 'fr');

  assert.equal(resolveInitialLang('zh', ['en-US']), 'zh');
  assert.equal(resolveInitialLang('en', ['zh-CN']), 'en');
  assert.equal(resolveInitialLang('ja', ['zh-CN']), 'ja');
  assert.equal(resolveInitialLang('zh-hant', ['en-US']), 'zh-hant');
  assert.equal(resolveInitialLang('fr-FR', ['de-DE']), 'fr');
  assert.equal(resolveInitialLang('invalid-lang', ['ko-KR']), 'ko');
  assert.equal(resolveInitialLang('__proto__', ['ru-RU']), 'ru');
  assert.equal(resolveInitialLang(null, ['zh-TW', 'en-US']), 'zh-hant');
  assert.equal(resolveInitialLang(undefined, ['zh-Hans-SG']), 'zh');
  assert.equal(resolveInitialLang(null, ['ar-EG']), 'ar');
  assert.equal(resolveInitialLang(null, ['th-TH', 'vi-VN']), 'en');
  assert.equal(resolveInitialLang(null, []), 'en');
});

test('conversion helpers handle BCP-47, AppLang, endonym, RTL, and UpdateLocale consistently', () => {
  for (const meta of SUPPORTED_LANGUAGES) {
    assert.equal(toBcp47Locale(meta.id), meta.bcp47);
    assert.equal(toBcp47Locale(meta.bcp47), meta.bcp47);
    assert.equal(localeToAppLang(meta.bcp47), meta.id);
    assert.equal(localeToAppLang(meta.id), meta.id);
    assert.equal(getLanguageEndonym(meta.id), meta.endonym);
    assert.equal(getLanguageEndonym(meta.bcp47), meta.endonym);
    assert.equal(isRtlLocale(meta.id), meta.id === 'ar');
    assert.equal(isRtlLocale(meta.bcp47), meta.id === 'ar');
    assert.equal(toUpdateLocale(meta.id), meta.id === 'zh' || meta.id === 'zh-hant' ? 'zh' : 'en');
    assert.equal(toUpdateLocale(meta.bcp47), meta.id === 'zh' || meta.id === 'zh-hant' ? 'zh' : 'en');
  }
  assert.equal(toBcp47Locale('unknown'), 'en-US');
  assert.equal(localeToAppLang('unknown'), 'en');
  assert.equal(getLanguageEndonym('unknown'), 'English');
  assert.equal(isRtlLocale('unknown'), false);
  assert.equal(toUpdateLocale('unknown'), 'en');
});
