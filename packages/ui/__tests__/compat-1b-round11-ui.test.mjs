/**
 * Subtask 1B Round 11 regression tests (Final Polish) —
 * R10-P2-1 (revert mobile-shell.css to zero diff vs origin/main and render mobile [data-dir-select]
 *   with canonical Button density="mobile" inside gap-2 non-overlapping row),
 * R10-Caveat (CapabilityNotice bodyOverride falls through to localized copy when sanitization empties it),
 * UI-R2-B2B-Check6 (mobile preview scene awaits waitForConnPillDetach before both skills-deprecated-notice
 *   and low-version-notice captures).
 * (packages/ui/__tests__/compat-1b-round11-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  CapabilityNotice,
  ProjectDirectoryPicker,
  setLocale,
} from '../dist/index.js';
import { createHookDriver } from './helpers/hookDriver.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

test('R10-P2-1: mobile [data-dir-select] uses canonical Button with density="mobile" in gap-2 row and mobile-shell.css stays untouched vs origin/main', async () => {
  setLocale('en-US');
  const driver = createHookDriver();
  const makeProps = () => ({
    value: '/workspace/reports',
    variant: 'mobile',
    gatewayId: 'gw-r11',
    profileName: 'default',
    isConnected: true,
    onSelectPath: () => {},
    onBrowse: async () => ({
      ok: true,
      currentPath: '/workspace',
      rootPath: '/workspace',
      source: 'gateway_api',
      canCreate: true,
      canRename: true,
      entries: [{ name: 'reports', path: '/workspace/reports' }],
    }),
    onCreateDirectory: async () => ({ ok: true, path: '/workspace/new' }),
    onRenameDirectory: async () => ({ ok: true, path: '/workspace/renamed' }),
  });

  driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  await flushMicrotasks();
  const tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
  const html = renderToStaticMarkup(tree);

  const selectBtnMatch = /<button[^>]*data-dir-select="\/workspace\/reports"[^>]*>/.exec(html);
  assert.ok(selectBtnMatch, 'mobile picker must render [data-dir-select="/workspace/reports"]');
  assert.ok(
    selectBtnMatch[0].includes('data-variant="ghost"'),
    'mobile [data-dir-select] must use canonical Button primitive (data-variant="ghost")',
  );
  assert.ok(
    selectBtnMatch[0].includes('data-density="mobile"'),
    'mobile [data-dir-select] must pass density="mobile" to exempt from legacy ::after inset hack',
  );
  assert.ok(
    html.includes('gap-2'),
    'mobile tree row must preserve >= gap-2 (8px) non-overlapping spacing',
  );

  // Verify mobile-shell.css has no data-dir-select selector overrides
  const mobileCssPath = path.join(REPO_ROOT, 'packages', 'ui', 'src', 'styles', 'mobile-shell.css');
  const mobileCss = fs.readFileSync(mobileCssPath, 'utf8');
  assert.ok(
    !mobileCss.includes('data-dir-select'),
    'mobile-shell.css must not be modified with data-dir-select selector overrides',
  );
});

test('R10-Caveat: CapabilityNotice bodyOverride containing only raw URL/path falls through to localized copy without leaking raw input', () => {
  const feedback = {
    capabilityId: 'fsRename',
    gatewayId: 'gw-r11-override',
    reason: 'backend-disabled',
    currentVersion: '1.1.2',
    minRequiredVersion: '1.0.7',
    upgradeHint: null,
    titleKey: 'capability.backendDisabledTitle',
    bodyKey: 'capability.backendDisabledBody',
    actionKind: 'none',
    preserveDrafts: true,
    message: 'Disabled by backend or policy',
  };

  const sensitiveOverrides = [
    {
      raw: 'https://private.example/api/secret',
      forbidden: ['https://', 'private.example', '/api/secret'],
    },
    {
      raw: '/home/Sample User/private/Client Plans',
      forbidden: ['/home/', 'Sample', 'private', 'Client', 'Plans'],
    },
    {
      raw: 'C:\\Users\\Sample User\\private\\Client Plans',
      forbidden: ['C:\\', 'Users', 'Sample', 'private', 'Client', 'Plans'],
    },
  ];

  for (const [locale, expectedLocalized] of [
    ['zh-CN', '当前网关版本支持该功能'],
    ['en-US', 'This gateway version supports the feature'],
  ]) {
    setLocale(locale);
    for (const s of sensitiveOverrides) {
      const html = renderToStaticMarkup(
        React.createElement(CapabilityNotice, {
          feedback,
          bodyOverride: s.raw,
        }),
      );
      for (const bad of s.forbidden) {
        assert.ok(
          !html.includes(bad),
          `${locale}: bodyOverride "${s.raw}" leaked "${bad}" in: ${html}`,
        );
      }
      assert.ok(
        html.includes(expectedLocalized),
        `${locale}: empty sanitized bodyOverride must fall through to localized copy in: ${html}`,
      );
    }

    // Positive control: safe bodyOverride is still rendered
    const safeHtml = renderToStaticMarkup(
      React.createElement(CapabilityNotice, {
        feedback,
        bodyOverride: 'Safe localized note',
      }),
    );
    assert.ok(
      safeHtml.includes('Safe localized note'),
      `${locale}: safe bodyOverride must still render`,
    );
  }
});

test('UI-R2-B2B-Check6: scripts/preview/scenes/mobile.mjs awaits waitForConnPillDetach(page) before both skills-deprecated-notice and low-version-notice captures', () => {
  const mobileScenePath = path.join(REPO_ROOT, 'scripts', 'preview', 'scenes', 'mobile.mjs');
  const src = fs.readFileSync(mobileScenePath, 'utf8');

  const skillsIdx = src.indexOf("shotId: 'skills-deprecated-notice'");
  assert.ok(skillsIdx > 0, 'skills-deprecated-notice shot must exist in mobile.mjs');
  const beforeSkills = src.slice(Math.max(0, skillsIdx - 260), skillsIdx);
  assert.ok(
    beforeSkills.includes('await waitForConnPillDetach(page);'),
    'mobile.mjs must await waitForConnPillDetach(page) immediately before skills-deprecated-notice capture',
  );

  const lowVerIdx = src.indexOf("shotId: 'low-version-notice'");
  assert.ok(lowVerIdx > 0, 'low-version-notice shot must exist in mobile.mjs');
  const beforeLowVer = src.slice(Math.max(0, lowVerIdx - 260), lowVerIdx);
  assert.ok(
    beforeLowVer.includes('await waitForConnPillDetach(page);'),
    'mobile.mjs must await waitForConnPillDetach(page) immediately before low-version-notice capture',
  );
});
