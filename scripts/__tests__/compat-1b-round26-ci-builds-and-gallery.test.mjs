/**
 * Stage 1B Round 26 — CI Regression Tests for Linux Gate 5 Stryker, Flux Gallery & Mobile CDP
 * (scripts/__tests__/compat-1b-round26-ci-builds-and-gallery.test.mjs)
 *
 * Strictly self-contained RED->GREEN regressions for the 3 Linux CI failures on f04b424a:
 * 1. Gate 5 Stryker & Linux Unit Build: both `scripts/gates/build-desktop-unit.mjs --mobile-bridge`
 *    and `packages/desktop/scripts/build.mjs` must compile BOTH `packages/mobile/dist/capacitor-bridge.mjs`
 *    (Node ESM) and `packages/mobile/dist/capacitor-bridge.js` (browser IIFE) so fresh CI checkouts
 *    and Stryker sandboxes never fail with ENOENT reading `capacitor-bridge.js`.
 * 2. Flux Gallery Chromium (`scripts/verify/flux-gallery.mjs`): capturing the open `picker` overlay
 *    must use viewport capture (`fullPage: false`) so Chromium does not resize/blur the viewport and
 *    dismiss the open Radix DropdownMenu before clicking `Studio`.
 * 3. Blink CDP Mobile (`packages/mobile/__tests__/cdp-mobile-bridge.test.mjs`): the intentional browser
 *    401 wrong-password negative test must target an isolated loopback origin (`badAuthUrl`) so R21-Gap-1
 *    fail-closed browser taint does not block step 16d's valid WS connection to `gwUrl`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

test('CI-Job-1 (Stryker Sandbox & npm run build): both mobile bridge builders emit capacitor-bridge.js (IIFE browser) alongside capacitor-bridge.mjs (ESM)', () => {
  const unitBuilderPath = path.join(repoRoot, 'scripts/gates/build-desktop-unit.mjs');
  const desktopBuilderPath = path.join(repoRoot, 'packages/desktop/scripts/build.mjs');
  const unitBuilderSrc = fs.readFileSync(unitBuilderPath, 'utf8');
  const desktopBuilderSrc = fs.readFileSync(desktopBuilderPath, 'utf8');

  assert.match(
    unitBuilderSrc,
    /packages\/mobile\/dist\/capacitor-bridge\.mjs/,
    'build-desktop-unit.mjs must build capacitor-bridge.mjs',
  );
  assert.match(
    unitBuilderSrc,
    /packages\/mobile\/dist\/capacitor-bridge\.js['"`]/,
    'build-desktop-unit.mjs --mobile-bridge must also emit browser IIFE packages/mobile/dist/capacitor-bridge.js for Stryker sandbox',
  );
  assert.match(
    unitBuilderSrc,
    /format:\s*['"]iife['"]/,
    'build-desktop-unit.mjs must compile capacitor-bridge.js with format: iife',
  );

  assert.match(
    desktopBuilderSrc,
    /packages\/mobile\/dist\/capacitor-bridge\.mjs/,
    'packages/desktop/scripts/build.mjs must build capacitor-bridge.mjs',
  );
  assert.match(
    desktopBuilderSrc,
    /packages\/mobile\/dist\/capacitor-bridge\.js['"`]/,
    'packages/desktop/scripts/build.mjs must also emit browser IIFE packages/mobile/dist/capacitor-bridge.js during npm run build',
  );
  assert.match(
    desktopBuilderSrc,
    /format:\s*['"]iife['"]/,
    'packages/desktop/scripts/build.mjs must compile capacitor-bridge.js with format: iife',
  );
});

test('CI-Job-2 (Flux Gallery Open-Overlay Capture): capture("picker") disables fullPage viewport resize so Radix menu stays open for Studio click', () => {
  const galleryVerifyPath = path.join(repoRoot, 'scripts/verify/flux-gallery.mjs');
  const galleryVerifySrc = fs.readFileSync(galleryVerifyPath, 'utf8');

  assert.match(
    galleryVerifySrc,
    /capture\(\s*['"]picker['"]\s*,\s*(?:false|\{\s*fullPage:\s*false\s*\})\s*\)/,
    'flux-gallery.mjs must capture the open picker overlay with fullPage=false so Playwright does not resize/blur the viewport and dismiss the Radix menu',
  );
  assert.doesNotMatch(
    galleryVerifySrc,
    /capture\(\s*['"]picker['"]\s*\)/,
    'flux-gallery.mjs must not call fullPage capture("picker") while the Radix menu is open',
  );
});

test('CI-Job-3 (Mobile CDP Negative 401 Origin Isolation): wrong-password 401 test uses dedicated origin so R21-Gap-1 browser taint does not block step 16d WS connect', () => {
  const cdpMobilePath = path.join(repoRoot, 'packages/mobile/__tests__/cdp-mobile-bridge.test.mjs');
  const cdpMobileSrc = fs.readFileSync(cdpMobilePath, 'utf8');

  const wrongPwdBlockMatch = cdpMobileSrc.match(/const\s+authBad\s*=\s*await\s+send\([\s\S]{0,400}?wrong_password[\s\S]{0,200}?\);/);
  assert.ok(wrongPwdBlockMatch, 'cdp-mobile-bridge.test.mjs must contain authBad wrong_password test');
  assert.doesNotMatch(
    wrongPwdBlockMatch[0],
    /url:\s*'\$\{gwUrl\}'/,
    'authBad wrong_password 401 test must NOT target gwUrl (browser 401 hard-taints that origin under R21-Gap-1 and blocks step 16d)',
  );
  assert.match(
    wrongPwdBlockMatch[0],
    /url:\s*'\$\{badAuthUrl\}'/,
    'authBad wrong_password 401 test must target isolated badAuthUrl origin',
  );
});
