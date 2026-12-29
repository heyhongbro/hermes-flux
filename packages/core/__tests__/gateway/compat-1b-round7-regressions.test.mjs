/**
 * Subtask 1B Round 7 regression tests (Core) —
 * R6-P2-2 (redacting complete quoted and unquoted Windows/POSIX paths with spaces in the final
 * path component across zh & en while preserving outside SemVer 1.1.2).
 * (packages/core/__tests__/gateway/compat-1b-round7-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifySkillsRestError,
  classifySkillsRpcError,
  sanitizeCapabilityNoticeText,
} from '../../dist/index.js';

test('R6-P2-2 (Core Sanitization): redacts quoted and unquoted paths with spaces in the final component while preserving outside 1.1.2', () => {
  const cases = [
    {
      label: 'quoted Windows path',
      input: 'Revoked at "C:\\Users\\Sample User\\private\\Client Plans" (1.1.2)',
      forbidden: ['C:\\Users', 'Sample', 'private', 'Client', 'Plans', '" Plans"'],
    },
    {
      label: 'quoted POSIX path',
      input: 'Revoked at "/home/Sample User/private/Client Plans" (1.1.2)',
      forbidden: ['/home/', 'Sample', 'private', 'Client', 'Plans', '" Plans"'],
    },
    {
      label: 'single-quoted & backtick paths',
      input: "Blocked 'C:\\Users\\Sample User\\Client Plans' and `/home/Sample User/Client Plans` (1.1.2)",
      forbidden: ['C:\\Users', '/home/', 'Sample', 'Client', 'Plans'],
    },
    {
      label: 'unquoted Windows path before parenthesized semver',
      input: 'Revoked at C:\\Users\\Sample User\\private\\Client Plans (1.1.2)',
      forbidden: ['C:\\Users', 'Sample', 'private', 'Client', 'Plans'],
    },
    {
      label: 'unquoted POSIX path before parenthesized semver',
      input: 'Revoked at /home/Sample User/private/Client Plans (1.1.2)',
      forbidden: ['/home/', 'Sample', 'private', 'Client', 'Plans'],
    },
    {
      label: 'unquoted POSIX path before sentence period + semver',
      input: 'Revoked at /home/Sample User/private/Client Plans. Requires 1.1.2',
      forbidden: ['/home/', 'Sample', 'private', 'Client', 'Plans'],
    },
  ];

  for (const c of cases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(
        !cleaned.includes(bad),
        `${c.label}: sanitizeCapabilityNoticeText leaked "${bad}" in "${cleaned}"`,
      );
    }
    assert.ok(
      cleaned.includes('1.1.2'),
      `${c.label}: outside SemVer 1.1.2 must remain visible in "${cleaned}"`,
    );

    for (const lang of ['zh', 'en']) {
      const restErr = classifySkillsRestError({ status: 409, detail: c.input }, '/api/skills/toggle', lang);
      const rpcErr = classifySkillsRpcError({ code: -32000, message: c.input }, lang);
      for (const bad of c.forbidden) {
        assert.ok(
          !restErr.userMessage.includes(bad),
          `${c.label} REST(${lang}) leaked "${bad}" in "${restErr.userMessage}"`,
        );
        assert.ok(
          !rpcErr.userMessage.includes(bad),
          `${c.label} RPC(${lang}) leaked "${bad}" in "${rpcErr.userMessage}"`,
        );
      }
      assert.ok(
        restErr.userMessage.includes('1.1.2'),
        `${c.label} REST(${lang}) must preserve 1.1.2 in "${restErr.userMessage}"`,
      );
      assert.ok(
        rpcErr.userMessage.includes('1.1.2'),
        `${c.label} RPC(${lang}) must preserve 1.1.2 in "${rpcErr.userMessage}"`,
      );
    }
  }
});
