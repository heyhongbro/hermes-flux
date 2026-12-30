/**
 * Subtask 1B Round 9 regression tests (UI) —
 * R8-P2-1 (rendered CapabilityNotice in zh-CN & en-US preserves complete balanced safe quoted
 *   labels before an unquoted path and after rescued version context, discards in-path quotes,
 *   and preserves explicit version context followed by CJK/locale punctuation including localized
 *   skill_revoked errors ending in 需要 1.1.2。).
 * (packages/ui/__tests__/compat-1b-round9-ui.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { classifySkillsRpcError } from '@hermes-flux/core';
import { CapabilityNotice, setLocale } from '../dist/index.js';
import { buildSkillsCapabilityNotice } from '../dist/components-react/settings/SkillInstallDialog.js';

test('R8-P2-1 (Rendered UI — Safe Quoted Labels): CapabilityNotice preserves complete balanced safe labels before path and after version in zh-CN & en-US while discarding in-path quotes', () => {
  const cases = [
    {
      label: 'safe label with colon before POSIX path',
      rpc: { code: -32000, message: 'Revoked "safe label": /home/Sample User/private/Client Plans (1.1.2)' },
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['&quot;safe label&quot;', '1.1.2'],
    },
    {
      label: 'safe label after rescued version on POSIX path',
      rpc: { code: -32000, message: 'Revoked at /home/Sample User/private/Client Plans (1.1.2) "safe label"' },
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['&quot;safe label&quot;', '1.1.2'],
    },
    {
      label: 'in-path quote control discarded',
      rpc: { code: -32000, message: 'Revoked at /home/Sample User/private/Client "Acme" Plans (1.1.2)' },
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Acme', 'Plans'],
      required: ['1.1.2'],
    },
  ];

  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    for (const c of cases) {
      const rpcErr = classifySkillsRpcError(c.rpc, lang);
      const notice = buildSkillsCapabilityNotice(rpcErr, { gatewayId: 'gw-r9', currentVersion: '1.1.2' });
      assert.ok(notice, `${locale} ${c.label}: expected CapabilityNotice descriptor`);
      const html = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: notice }));
      for (const bad of c.forbidden) {
        assert.ok(!html.includes(bad), `${locale} ${c.label} leaked "${bad}" in: ${html}`);
      }
      for (const req of c.required) {
        assert.ok(html.includes(req), `${locale} ${c.label} must preserve ${req} in: ${html}`);
      }
    }
  }
});

test('R8-P2-1 (Rendered UI — Locale/CJK Punctuation): CapabilityNotice preserves 1.1.2 before CJK punctuation and localized skill_revoked errors in zh-CN & en-US', () => {
  const cases = [
    {
      label: 'requires 1.1.2。 on POSIX path',
      rpc: { code: -32000, message: 'Revoked at /home/Sample User/private/Client Plans requires 1.1.2。' },
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: '需要 1.1.2。 on POSIX path',
      rpc: { code: -32000, message: 'Revoked at /home/Sample User/private/Client Plans 需要 1.1.2。' },
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: '需要 1.1.2。 on Windows path',
      rpc: { code: -32000, message: 'Revoked at C:\\Users\\Sample User\\private\\Client Plans 需要 1.1.2。' },
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'localized skill_revoked POSIX path ending in 需要 1.1.2。',
      rpc: {
        code: -32000,
        data: { code: 'skill_revoked' },
        message: '策略拦截：/home/Sample User/private/Client Plans 需要 1.1.2。',
      },
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'localized skill_revoked Windows path ending in 需要 1.1.2。',
      rpc: {
        code: -32000,
        data: { code: 'skill_revoked' },
        message: '策略拦截：C:\\Users\\Sample User\\private\\Client Plans 需要 1.1.2。',
      },
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
  ];

  for (const [locale, lang] of [
    ['zh-CN', 'zh'],
    ['en-US', 'en'],
  ]) {
    setLocale(locale);
    for (const c of cases) {
      const rpcErr = classifySkillsRpcError(c.rpc, lang);
      const notice = buildSkillsCapabilityNotice(rpcErr, { gatewayId: 'gw-r9', currentVersion: '1.1.2' });
      assert.ok(notice, `${locale} ${c.label}: expected CapabilityNotice descriptor`);
      const html = renderToStaticMarkup(React.createElement(CapabilityNotice, { feedback: notice }));
      for (const bad of c.forbidden) {
        assert.ok(!html.includes(bad), `${locale} ${c.label} leaked "${bad}" in: ${html}`);
      }
      assert.ok(html.includes('1.1.2'), `${locale} ${c.label} must preserve 1.1.2 in: ${html}`);
    }
  }
});
