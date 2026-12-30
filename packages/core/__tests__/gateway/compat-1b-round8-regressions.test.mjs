/**
 * Subtask 1B Round 8 regression tests (Core) —
 * R7-P2-2 (same-quote balanced span redaction for quoted paths containing inner apostrophes
 *   while preserving safe quoted text, plus fail-closed unquoted path discard with explicit
 *   standalone SemVer rescue across Windows & POSIX paths in zh & en).
 * (packages/core/__tests__/gateway/compat-1b-round8-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  classifySkillsRestError,
  classifySkillsRpcError,
  sanitizeCapabilityNoticeText,
} from '../../dist/index.js';

test('R7-P2-2 (Core Sanitization — Same-Quote Balanced Spans): redacts quoted paths containing inner apostrophes completely while preserving safe quoted text and outside 1.1.2', () => {
  const cases = [
    {
      label: 'double-quoted POSIX path with apostrophe',
      input: 'Revoked at "/home/O\'Brien/private/Client Plans" (1.1.2)',
      forbidden: ['/home/', "O'Brien", 'Brien', "'", 'private', 'Client', 'Plans'],
    },
    {
      label: 'double-quoted Windows path with apostrophe',
      input: 'Revoked at "C:\\Users\\O\'Brien\\private\\Client Plans" (1.1.2)',
      forbidden: ['C:\\', 'Users', "O'Brien", 'Brien', "'", 'private', 'Client', 'Plans'],
    },
    {
      label: 'single-quoted POSIX path with inner apostrophe',
      input: "Revoked at '/home/O'Brien/private/Client Plans' (1.1.2)",
      forbidden: ['/home/', "O'Brien", 'Brien', 'private', 'Client', 'Plans'],
    },
    {
      label: 'safe quoted label alongside sensitive quoted path',
      input: 'Blocked "safe label" at "/home/O\'Brien/private/Client Plans" (1.1.2)',
      forbidden: ['/home/', "O'Brien", 'Brien', "'", 'private', 'Client', 'Plans'],
      required: ['"safe label"', '1.1.2'],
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
    for (const req of c.required ?? ['1.1.2']) {
      assert.ok(
        cleaned.includes(req),
        `${c.label}: sanitizeCapabilityNoticeText must preserve "${req}" in "${cleaned}"`,
      );
    }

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
      for (const req of c.required ?? ['1.1.2']) {
        assert.ok(
          restErr.userMessage.includes(req),
          `${c.label} REST(${lang}) must preserve "${req}" in "${restErr.userMessage}"`,
        );
        assert.ok(
          rpcErr.userMessage.includes(req),
          `${c.label} RPC(${lang}) must preserve "${req}" in "${rpcErr.userMessage}"`,
        );
      }
    }
  }
});

test('R7-P2-2 (Core Sanitization — Fail-Closed Unquoted Path Discard + Explicit Version Rescue): discards entire unquoted path tail while rescuing only validated standalone SemVer', () => {
  const rescueCases = [
    {
      label: 'unquoted POSIX path with parenthesized segment and outside semver',
      input: 'Revoked at /home/Sample User/private/Client (Acme) Plans (1.1.2)',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Acme', '(Acme)', 'Plans'],
      expectedVersion: '1.1.2',
    },
    {
      label: 'unquoted Windows path with parenthesized segment and outside semver',
      input: 'Revoked at C:\\Users\\Sample User\\private\\Client (Acme) Plans (1.1.2)',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Acme', '(Acme)', 'Plans'],
      expectedVersion: '1.1.2',
    },
    {
      label: 'unquoted POSIX path followed by requires semver',
      input: 'Revoked at /home/Sample User/private/Client Plans requires 1.1.2',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
      expectedVersion: '1.1.2',
    },
    {
      label: 'unquoted Windows path followed by requires semver',
      input: 'Revoked at C:\\Users\\Sample User\\private\\Client Plans requires 1.1.2',
      forbidden: ['C:\\', 'Users', 'Sample', 'User', 'private', 'Client', 'Plans'],
      expectedVersion: '1.1.2',
    },
    {
      label: 'unquoted POSIX path with standalone v-prefixed semver',
      input: 'Revoked at /home/Sample User/private/Client Plans v1.1.2',
      forbidden: ['/home/', 'Sample', 'User', 'private', 'Client', 'Plans'],
      expectedVersion: '1.1.2',
    },
  ];

  for (const c of rescueCases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(
        !cleaned.includes(bad),
        `${c.label}: sanitizeCapabilityNoticeText leaked "${bad}" in "${cleaned}"`,
      );
    }
    assert.ok(
      cleaned.includes(c.expectedVersion),
      `${c.label}: sanitizeCapabilityNoticeText must rescue "${c.expectedVersion}" in "${cleaned}"`,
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
        restErr.userMessage.includes(c.expectedVersion),
        `${c.label} REST(${lang}) must preserve "${c.expectedVersion}" in "${restErr.userMessage}"`,
      );
      assert.ok(
        rpcErr.userMessage.includes(c.expectedVersion),
        `${c.label} RPC(${lang}) must preserve "${c.expectedVersion}" in "${rpcErr.userMessage}"`,
      );
    }
  }

  // Negative controls: path-internal versions and invalid SemVer MUST NOT be rescued
  const noRescueCases = [
    { input: 'Revoked at /home/user/v2.3.4/secret', forbidden: ['2.3.4', '/home/', 'secret'] },
    { input: 'Revoked at /home/user/2.3.4/secret', forbidden: ['2.3.4', '/home/', 'secret'] },
    { input: 'Revoked at C:\\Users\\2.3.4\\secret', forbidden: ['2.3.4', 'C:\\', 'secret'] },
    { input: 'Revoked at /home/user/Client (0.22.5-01)', forbidden: ['0.22.5-01', '/home/', 'Client'] },
  ];
  for (const c of noRescueCases) {
    const cleaned = sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(
        !cleaned.includes(bad),
        `no-rescue control leaked "${bad}" in "${cleaned}" from "${c.input}"`,
      );
    }
  }
});
