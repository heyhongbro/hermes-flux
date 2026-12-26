import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

test('first paint restores the canonical desktop theme before CSS and respects the mobile bridge', () => {
  const html = fs.readFileSync(new URL('../../dist/renderer/index.html', import.meta.url), 'utf8');
  const script = '<script src="initialTheme.js"></script>';
  assert.ok(html.includes(script) && html.indexOf(script) < html.indexOf('<link rel="stylesheet"'));
  const req = createRequire(import.meta.url);
  const file = req.resolve('../../dist/renderer/initialTheme.js');
  const saved = ['localStorage', 'document'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const [current, legacy, mobile, expected] of [
      ['jade-white', null, null, 'jade-white'],
      ['ayu-light', null, null, 'jade-white'],
      [null, 'warm-paper', null, 'jade-white'],
      ['obsidian-gold', 'warm-paper', null, 'obsidian-gold'],
      ['invalid', null, null, 'obsidian-gold'],
      ['blocked', null, null, 'obsidian-gold'],
      ['obsidian-gold', null, 'light', 'jade-white'],
      ['jade-white', null, 'dark', 'obsidian-gold'],
    ]) {
      const dataset = { theme: mobile === 'light' ? 'jade-white' : 'obsidian-gold', appearance: mobile };
      globalThis.document = { documentElement: { dataset } };
      Object.defineProperty(globalThis, 'localStorage', {configurable:true, value: {getItem(key) {
        if (current === 'blocked') throw Error('disabled');
        return key === 'hermes_flux_theme' ? current : legacy;
      }}});
      delete req.cache[file];
      req(file);
      assert.equal(dataset.theme, expected);
      if (mobile) assert.equal(dataset.appearance, mobile);
    }
  } finally {
    delete req.cache[file];
    for (const [key, value] of saved) {
      if (value) Object.defineProperty(globalThis, key, value);
      else delete globalThis[key];
    }
  }
});

test('first paint syncs html lang and RTL dir before CSS load', () => {
  const req = createRequire(import.meta.url);
  const file = req.resolve('../../dist/renderer/initialTheme.js');
  const saved = ['localStorage', 'document', 'window', 'navigator'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  try {
    for (const [savedLang, nativeInfo, iosLocales, userAgent, navLangs, expectedLang, expectedDir] of [
      ['ar', null, null, '', ['en-US'], 'ar-SA', 'rtl'],
      [null, { explicitArg: false, locales: ['ja_JP.UTF-8'] }, null, '', ['en-US'], 'ja-JP', 'ltr'],
      [null, { explicitArg: false, locales: ['th-TH'] }, null, '', ['zh-CN'], 'en-US', 'ltr'],
      [null, null, ['ar-SA'], '', ['en-US'], 'ar-SA', 'rtl'],
      [null, null, null, 'Mozilla/5.0 HermesLocales/th-TH%2Cko-KR', ['en-US'], 'ko-KR', 'ltr'],
      ['zh-hant', null, null, '', ['en-US'], 'zh-TW', 'ltr'],
    ]) {
      const root = { dataset: {}, lang: '', dir: '' };
      globalThis.document = { documentElement: root };
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: { getItem: (k) => (k === 'hermes_flux_lang' ? savedLang : null) },
      });
      const winObj = {};
      if (nativeInfo) winObj.hermesDesktop = { getSystemLocaleInfo: () => nativeInfo };
      if (iosLocales) winObj.__hermesNativeSystemLocales = iosLocales;
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: winObj,
      });
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { languages: navLangs, language: navLangs[0] || '', userAgent },
      });
      delete req.cache[file];
      req(file);
      assert.equal(root.lang, expectedLang);
      assert.equal(root.dir, expectedDir);
    }
  } finally {
    delete req.cache[file];
    for (const [key, value] of saved) {
      if (value) Object.defineProperty(globalThis, key, value);
      else delete globalThis[key];
    }
  }
});

test('browser preview loads first-paint preferences before styles without overwriting migrated values', () => {
  const server = fs.readFileSync(new URL('../../../../scripts/start-browser-live.mjs', import.meta.url), 'utf8');
  const preflight = server.indexOf('/renderer/initialTheme.js?v=');
  assert.ok(preflight >= 0 && preflight < server.indexOf('/renderer/styles.css?v='));
  assert.doesNotMatch(server, /localStorage\.setItem\('hermes_flux_theme'/);
});
