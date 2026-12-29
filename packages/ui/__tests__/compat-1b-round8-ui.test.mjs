/**
 * Subtask 1B Round 8 regression tests (UI) —
 * R7-P2-1 (SkillInstallDialog binds search query draft to targetProfile at render time so
 *   switching (A, work) -> (B, other) while open renders "" immediately on the VERY FIRST render
 *   in BOTH dialog and page modes and never submits the prior bot's draft, while gateway-only
 *   changes (A, work) -> (B, work) preserve "keep" and reload B with "keep"),
 * R7-P2-2 (rendered CapabilityNotice in zh-CN & en-US redacts quoted apostrophe paths and
 *   unquoted parenthesized/requires-semver paths completely while preserving 1.1.2 and safe quotes).
 * (packages/ui/__tests__/compat-1b-round8-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { classifySkillsRpcError } from '@hermes-flux/core';
import { CapabilityNotice, setLocale } from '../dist/index.js';
import {
  SkillInstallDialog,
  buildSkillsCapabilityNotice,
} from '../dist/components-react/settings/SkillInstallDialog.js';
import { createHookDriver } from './helpers/hookDriver.mjs';

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

test('R7-P2-1 (SkillInstallDialog): profile-bound render-time query clears immediately on the very first render of another bot in dialog and page modes, while gateway-only switch preserves query', async () => {
  setLocale('en-US');

  for (const presentation of ['dialog', 'page']) {
    // Part 1: (A, work) -> type "never submitted" -> switch to (B, other) while open
    {
      const driver = createHookDriver();
      const searchCalls = [];

      const makeProps = (gwId, profile) => ({
        open: true,
        presentation,
        gatewayId: gwId,
        gatewayVersion: '1.1.2',
        targetProfile: profile,
        installedNames: new Set(),
        onClose: () => {},
        onNotify: () => {},
        onSearchSkills: async (prof, query) => {
          searchCalls.push([gwId, prof, query]);
          return { ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } };
        },
        onInstallSkill: async () => ({ ok: true }),
      });

      driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));
      await flushMicrotasks();
      let tree = driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));

      driver.findByType(tree, 'input').props.onChange({
        target: { value: 'never submitted' },
        currentTarget: { value: 'never submitted' },
      });
      tree = driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));
      assert.equal(driver.findByType(tree, 'input')?.props?.value, 'never submitted');

      // VERY FIRST render of (B, other) while open — BEFORE any follow-up render!
      const firstOtherTree = driver.render(React.createElement(SkillInstallDialog, makeProps('B', 'other')));
      assert.equal(
        driver.findByType(firstOtherTree, 'input')?.props?.value,
        '',
        `${presentation}: VERY FIRST render of (B, other) MUST display empty query immediately, not "never submitted"`,
      );

      // Even submitting the form from the very first (B, other) tree MUST NOT submit "never submitted"
      const formNode = driver.findByType(firstOtherTree, 'form');
      formNode.props.onSubmit({ preventDefault() {} });
      await flushMicrotasks();

      assert.deepEqual(
        searchCalls.filter(([, , q]) => q === 'never submitted'),
        [],
        `${presentation}: "never submitted" MUST NEVER be sent on (B, other)`,
      );

      // Switching back to (A, work) must NOT resurrect the cleared draft
      const backTree = driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));
      assert.equal(
        driver.findByType(backTree, 'input')?.props?.value,
        '',
        `${presentation}: switching back to (A, work) must not resurrect cleared draft`,
      );
    }

    // Part 2: gateway-only change (A, work) -> (B, work) preserves "keep" immediately and searches B with "keep"
    {
      const driver = createHookDriver();
      const searchCalls = [];

      const makeProps = (gwId, profile) => ({
        open: true,
        presentation,
        gatewayId: gwId,
        gatewayVersion: '1.1.2',
        targetProfile: profile,
        installedNames: new Set(),
        onClose: () => {},
        onNotify: () => {},
        onSearchSkills: async (prof, query) => {
          searchCalls.push([gwId, prof, query]);
          return { ok: true, data: { rows: [], page: 1, totalPages: 1, total: 0 } };
        },
        onInstallSkill: async () => ({ ok: true }),
      });

      driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));
      await flushMicrotasks();
      let tree = driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));

      driver.findByType(tree, 'input').props.onChange({
        target: { value: 'keep' },
        currentTarget: { value: 'keep' },
      });
      driver.render(React.createElement(SkillInstallDialog, makeProps('A', 'work')));

      const firstBWorkTree = driver.render(React.createElement(SkillInstallDialog, makeProps('B', 'work')));
      assert.equal(
        driver.findByType(firstBWorkTree, 'input')?.props?.value,
        'keep',
        `${presentation}: gateway-only switch on same targetProfile must preserve "keep" on first render`,
      );
      await flushMicrotasks();
      assert.deepEqual(
        searchCalls,
        [
          ['A', 'work', ''],
          ['B', 'work', 'keep'],
        ],
        `${presentation}: gateway-only switch on same targetProfile must reload B with "keep"`,
      );
    }
  }
});

test('R7-P2-2 (Rendered UI): CapabilityNotice redacts quoted apostrophe paths and unquoted parenthesized/requires-semver paths across zh-CN & en-US while keeping 1.1.2 and safe quotes', () => {
  const cases = [
    {
      payload: 'Revoked at "/home/O\'Brien/private/Client Plans" (1.1.2)',
      forbidden: ['/home/', "O'Brien", 'Brien', 'private', 'Client', 'Plans', "'"],
      required: ['1.1.2'],
    },
    {
      payload: 'Revoked at "C:\\Users\\O\'Brien\\private\\Client Plans" (1.1.2)',
      forbidden: ['C:\\', 'Users', "O'Brien", 'Brien', 'private', 'Client', 'Plans', "'"],
      required: ['1.1.2'],
    },
    {
      payload: 'Revoked at /home/Sample User/private/Client (Acme) Plans (1.1.2)',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Acme', 'Plans'],
      required: ['1.1.2'],
    },
    {
      payload: 'Revoked at C:\\Users\\Sample User\\private\\Client (Acme) Plans (1.1.2)',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Acme', 'Plans'],
      required: ['1.1.2'],
    },
    {
      payload: 'Revoked at /home/Sample User/private/Client Plans requires 1.1.2',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['1.1.2'],
    },
    {
      payload: 'Revoked at C:\\Users\\Sample User\\private\\Client Plans requires 1.1.2',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['1.1.2'],
    },
    {
      payload: 'Revoked "safe label" at "/home/O\'Brien/private/Client Plans" (1.1.2)',
      forbidden: ['/home/', "O'Brien", 'Brien', 'private', 'Client', 'Plans'],
      required: ['safe label', '1.1.2'],
    },
  ];

  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    for (const c of cases) {
      const rpcErr = classifySkillsRpcError({ code: -32000, message: c.payload }, lang);
      const notice = buildSkillsCapabilityNotice(rpcErr, { gatewayId: 'gw-r8', currentVersion: '1.1.2' });
      const html = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: notice }));
      for (const bad of c.forbidden) {
        assert.ok(!html.includes(bad), `${locale} leaked "${bad}" for "${c.payload}" in: ${html}`);
      }
      for (const req of c.required) {
        assert.ok(html.includes(req), `${locale} must preserve "${req}" for "${c.payload}" in: ${html}`);
      }
    }
  }
});
