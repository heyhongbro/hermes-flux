/**
 * Subtask 1B Round 9 regression tests (Core) —
 * R8-P2-1 (preserving balanced safe quoted labels before an unquoted path and after rescued
 *   version context while discarding quotes inside the unquoted path, plus supporting CJK/locale
 *   punctuation and CJK version keywords at version boundaries across Windows & POSIX paths).
 * (packages/core/__tests__/gateway/compat-1b-round9-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifySkillsRestError,
  classifySkillsRpcError,
  sanitizeCapabilityNoticeText,
} from '../../dist/index.js';

test('R8-P2-1 (Core Sanitization — Safe Quoted Labels): preserves complete balanced safe labels before unquoted path and after rescued version while discarding in-path quotes', () => {
  const preserveCases = [
    {
      label: 'safe label with colon before POSIX path',
      input: 'Revoked "safe label": /home/Sample User/private/Client Plans (1.1.2)',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['"safe label"', '1.1.2'],
    },
    {
      label: 'safe label with colon before Windows path',
      input: 'Revoked "safe label": C:\\Users\\Sample User\\private\\Client Plans (1.1.2)',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['"safe label"', '1.1.2'],
    },
    {
      label: 'safe label after rescued version on POSIX path',
      input: 'Revoked at /home/Sample User/private/Client Plans (1.1.2) "safe label"',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['"safe label"', '1.1.2'],
    },
    {
      label: 'safe label after rescued version on Windows path',
      input: 'Revoked at C:\\Users\\Sample User\\private\\Client Plans (1.1.2) "safe label"',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
      required: ['"safe label"', '1.1.2'],
    },
  ];

  for (const c of preserveCases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(!cleaned.includes(bad), `${c.label}: leaked "${bad}" in "${cleaned}"`);
    }
    for (const req of c.required) {
      assert.ok(cleaned.includes(req), `${c.label}: must preserve ${req} in "${cleaned}"`);
    }

    for (const lang of ['zh', 'en']) {
      const restErr = classifySkillsRestError({ status: 409, detail: c.input }, '/api/skills/toggle', lang);
      const rpcErr = classifySkillsRpcError({ code: -32000, message: c.input }, lang);
      for (const bad of c.forbidden) {
        assert.ok(!restErr.userMessage.includes(bad), `${c.label} REST(${lang}) leaked "${bad}"`);
        assert.ok(!rpcErr.userMessage.includes(bad), `${c.label} RPC(${lang}) leaked "${bad}"`);
      }
      for (const req of c.required) {
        assert.ok(
          restErr.userMessage.includes(req),
          `${c.label} REST(${lang}) must preserve ${req} in "${restErr.userMessage}"`,
        );
        assert.ok(
          rpcErr.userMessage.includes(req),
          `${c.label} RPC(${lang}) must preserve ${req} in "${rpcErr.userMessage}"`,
        );
      }
    }
  }

  // Controls: quotes inside the ambiguous unquoted path BEFORE version or after a second unquoted path MUST stay discarded
  const inPathQuote = sanitizeCapabilityNoticeText(
    'Revoked at /home/Sample User/private/Client "Acme" Plans (1.1.2)',
  );
  for (const bad of ['Acme', '"Acme"', 'Sample', 'Plans', '/home/']) {
    assert.ok(!inPathQuote.includes(bad), `in-path quote control leaked "${bad}" in "${inPathQuote}"`);
  }
  assert.ok(inPathQuote.includes('1.1.2'), `in-path quote control must preserve 1.1.2 in "${inPathQuote}"`);

  const postSecondPathQuote = sanitizeCapabilityNoticeText(
    'Revoked at /home/Sample User/private/Client Plans (1.1.2) /var/secret/dir "leaked"',
  );
  for (const bad of ['/var/secret', 'leaked', 'Sample', 'Plans']) {
    assert.ok(
      !postSecondPathQuote.includes(bad),
      `second-path quote control leaked "${bad}" in "${postSecondPathQuote}"`,
    );
  }
  assert.ok(postSecondPathQuote.includes('1.1.2'));
});

test('R8-P2-1 (Core Sanitization — CJK & Locale Punctuation): rescues explicit version context before CJK punctuation and CJK keywords across Windows & POSIX paths', () => {
  const cases = [
    {
      label: 'ASCII requires with CJK full-stop on POSIX path',
      input: 'Revoked at /home/Sample User/private/Client Plans requires 1.1.2。',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'ASCII requires with CJK full-stop on Windows path',
      input: 'Revoked at C:\\Users\\Sample User\\private\\Client Plans requires 1.1.2。',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'CJK 需要 with CJK full-stop on POSIX path',
      input: 'Revoked at /home/Sample User/private/Client Plans 需要 1.1.2。',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'CJK 需要 with CJK full-stop on Windows path',
      input: 'Revoked at C:\\Users\\Sample User\\private\\Client Plans 需要 1.1.2。',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'CJK 升级至 without space on POSIX path',
      input: 'Revoked at /home/Sample User/private/Client Plans 升级至1.1.2。',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'fullwidth parenthesized semver on POSIX path',
      input: 'Revoked at /home/Sample User/private/Client Plans（1.1.2）',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
    {
      label: 'standalone v-prefixed semver before CJK full-stop',
      input: 'Revoked at /home/Sample User/private/Client Plans v1.1.2。',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
    },
  ];

  for (const c of cases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(!cleaned.includes(bad), `${c.label}: leaked "${bad}" in "${cleaned}"`);
    }
    assert.ok(cleaned.includes('1.1.2'), `${c.label}: must preserve 1.1.2 in "${cleaned}"`);

    for (const lang of ['zh', 'en']) {
      const restErr = classifySkillsRestError({ status: 409, detail: c.input }, '/api/skills/toggle', lang);
      const rpcErr = classifySkillsRpcError({ code: -32000, message: c.input }, lang);
      assert.ok(restErr.userMessage.includes('1.1.2'), `${c.label} REST(${lang}) must preserve 1.1.2`);
      assert.ok(rpcErr.userMessage.includes('1.1.2'), `${c.label} RPC(${lang}) must preserve 1.1.2`);
      for (const bad of c.forbidden) {
        assert.ok(!restErr.userMessage.includes(bad), `${c.label} REST(${lang}) leaked "${bad}"`);
        assert.ok(!rpcErr.userMessage.includes(bad), `${c.label} RPC(${lang}) leaked "${bad}"`);
      }
    }
  }

  // Localized skill_revoked RPC errors ending in 需要 1.1.2。 (both POSIX and Windows)
  for (const msg of [
    '策略拦截：/home/Sample User/private/Client Plans 需要 1.1.2。',
    '策略拦截：C:\\Users\\Sample User\\private\\Client Plans 需要 1.1.2。',
  ]) {
    for (const lang of ['zh', 'en']) {
      const rpcErr = classifySkillsRpcError(
        { code: -32000, data: { code: 'skill_revoked' }, message: msg },
        lang,
      );
      assert.equal(rpcErr.kind, 'skill-revoked');
      assert.ok(rpcErr.userMessage.includes('1.1.2'), `localized RPC(${lang}) must preserve 1.1.2: ${rpcErr.userMessage}`);
      for (const bad of ['/home/', 'C:\\', 'Sample', 'private', 'Client', 'Plans']) {
        assert.ok(!rpcErr.userMessage.includes(bad), `localized RPC(${lang}) leaked "${bad}": ${rpcErr.userMessage}`);
      }
    }
  }
});
