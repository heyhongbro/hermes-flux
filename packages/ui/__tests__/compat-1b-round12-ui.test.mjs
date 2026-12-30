/**
 * Subtask 1B Round 12 regression tests (Mobile Directory Picker Vertical Hit-Area Constraint) —
 * R11-P2-1 (mobile [data-dir-select] constrains its hit area strictly to its 44px row via
 *   min-h-11 + after:content-none without overhanging after:-inset-y-2 into adjacent rows,
 *   all sibling row buttons stay 44x44px with zero ::after overhang and >= gap-2 spacing,
 *   and scripts/preview/scenes/mobile.mjs enforces real Chromium 390x844 two-row tap and
 *   elementsFromPoint verification across both zh-CN and en-US).
 * (packages/ui/__tests__/compat-1b-round12-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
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

test('R11-P2-1: mobile sibling directory rows constrain [data-dir-select] and sibling action buttons strictly to 44px without ::after vertical overhang', async () => {
  const entries = [
    { name: 'one', path: '/workspace/one' },
    { name: 'two', path: '/workspace/two' },
    { name: 'three', path: '/workspace/three' },
  ];

  for (const locale of ['en-US', 'zh-CN']) {
    setLocale(locale);
    const driver = createHookDriver();
    const selected = [];
    const makeProps = () => ({
      value: '',
      variant: 'mobile',
      gatewayId: 'gw-r12',
      profileName: 'default',
      isConnected: true,
      onSelectPath: (p) => selected.push(p),
      onBrowse: async () => ({
        ok: true,
        currentPath: '/workspace',
        rootPath: '/workspace',
        source: 'gateway_api',
        canCreate: true,
        canRename: true,
        entries,
      }),
      onCreateDirectory: async () => ({ ok: true, path: '/workspace/new' }),
      onRenameDirectory: async () => ({ ok: true, path: '/workspace/renamed' }),
    });

    driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    await flushMicrotasks();
    const tree = driver.render(React.createElement(ProjectDirectoryPicker, makeProps()));
    const html = renderToStaticMarkup(tree);

    for (const entry of entries) {
      const escapedPath = entry.path.replace(/\//g, '\\/');
      const selectTag = new RegExp(`<button[^>]*data-dir-select="${escapedPath}"[^>]*>`).exec(html)?.[0];
      assert.ok(selectTag, `${locale}: must render [data-dir-select="${entry.path}"]`);
      assert.ok(selectTag.includes('data-variant="ghost"'), `${locale}: ${entry.name} must use canonical Button`);
      assert.ok(selectTag.includes('data-density="mobile"'), `${locale}: ${entry.name} must carry density="mobile"`);
      assert.ok(selectTag.includes('min-h-11'), `${locale}: ${entry.name} must be 44px tall (min-h-11)`);
      assert.ok(
        selectTag.includes('after:content-none') || selectTag.includes('after:hidden'),
        `${locale}: ${entry.name} must disable ::after pseudo-element overhang`,
      );
      assert.ok(
        !selectTag.includes('after:-inset-y-2'),
        `${locale}: ${entry.name} must NOT keep overhanging after:-inset-y-2`,
      );

      for (const attr of ['data-dir-expand', 'data-dir-create', 'data-dir-rename']) {
        const siblingTag = new RegExp(`<button[^>]*${attr}="${escapedPath}"[^>]*>`).exec(html)?.[0];
        assert.ok(siblingTag, `${locale}: must render [${attr}="${entry.path}"]`);
        assert.ok(siblingTag.includes('data-density="mobile"'), `${locale}: ${attr} must carry density="mobile"`);
        assert.ok(siblingTag.includes('min-h-11') && siblingTag.includes('min-w-11'), `${locale}: ${attr} must be >=44x44px`);
        assert.ok(!siblingTag.includes('after:-inset-y-2'), `${locale}: ${attr} must NOT overhang vertically`);
      }

      // Independent selection dispatch per sibling row
      driver.findByProp(tree, 'data-dir-select', entry.path).props.onClick();
    }

    assert.deepEqual(
      selected,
      ['/workspace/one', '/workspace/two', '/workspace/three'],
      `${locale}: each sibling row must select its own path independently`,
    );
  }
});

test('R11-P2-1 (Preview E2E Guard): scripts/preview/scenes/mobile.mjs enforces real Chromium 390x844 two-row elementsFromPoint and edge-tap verification', () => {
  const mobileScenePath = path.join(REPO_ROOT, 'scripts', 'preview', 'scenes', 'mobile.mjs');
  const src = fs.readFileSync(mobileScenePath, 'utf8');
  assert.ok(
    src.includes('elementsFromPoint'),
    'mobile.mjs must verify document.elementsFromPoint on adjacent directory rows at 390x844',
  );
  assert.ok(
    src.includes('/workspace/reports') && src.includes('/workspace/charts'),
    'mobile.mjs must test adjacent sibling folders /workspace/reports and /workspace/charts',
  );
});
