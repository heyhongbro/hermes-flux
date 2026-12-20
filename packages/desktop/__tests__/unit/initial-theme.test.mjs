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

test('browser preview loads first-paint preferences before styles without overwriting migrated values', () => {
  const server = fs.readFileSync(new URL('../../../../scripts/start-browser-live.mjs', import.meta.url), 'utf8');
  const preflight = server.indexOf('/renderer/initialTheme.js?v=');
  assert.ok(preflight >= 0 && preflight < server.indexOf('/renderer/styles.css?v='));
  assert.doesNotMatch(server, /localStorage\.setItem\('hermes_flux_theme'/);
});
