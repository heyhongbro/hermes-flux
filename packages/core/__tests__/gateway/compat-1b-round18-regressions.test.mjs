/**
 * Subtask 1B Round 18 Core regression tests (`R17-P2-4`, `R17-P2-5`) —
 * R17-P2-4 (POSIX & Windows paths immediately following opening-tag `]` inside paired custom tags are redacted
 *           in both locales while preserving safe labels and 1.1.2, and keeping [custom-tag]plan[/custom-tag] intact),
 * R17-P2-5 (constant-width O(n) closing-tag shielding eliminates quadratic sentinel-collision stalls on both
 *           the exact 1,553-char underscore collision payload and 30,000-char PUA stress payloads).
 * (packages/core/__tests__/gateway/compat-1b-round18-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import * as core from '../../dist/index.js';

test('R17-P2-4 (Core): POSIX and Windows paths immediately inside paired tags are redacted in both locales while safe labels and versions survive', () => {
  const cases = [
    {
      input: 'Revoked [custom-tag]/home/alice[/custom-tag] (1.1.2)',
      forbidden: ['/home/alice', '/home', 'alice'],
      expectedKeep: ['[custom-tag]', '1.1.2'],
    },
    {
      input: 'Revoked [outer][inner]/ClientPlans[/inner][/outer] (1.1.2)',
      forbidden: ['/ClientPlans', 'ClientPlans'],
      expectedKeep: ['[outer][inner]', '1.1.2'],
    },
    {
      input: 'Revoked [custom-tag]C:\\Users\\Alice\\secret[/custom-tag] (1.1.2)',
      forbidden: ['Users', 'Alice', 'secret'],
      expectedKeep: ['[custom-tag]', '1.1.2'],
    },
    {
      input: 'Revoked "[custom-tag]/home/alice[/custom-tag]" (1.1.2)',
      forbidden: ['/home/alice', 'alice'],
      expectedKeep: ['1.1.2'],
    },
  ];

  for (const c of cases) {
    const clean = core.sanitizeCapabilityNoticeText(c.input);
    for (const bad of c.forbidden) {
      assert.ok(!clean.includes(bad), `"${c.input}" leaked "${bad}" into "${clean}"`);
    }
    for (const keep of c.expectedKeep) {
      assert.ok(clean.includes(keep), `"${c.input}" lost "${keep}" in "${clean}"`);
    }

    for (const lang of ['en', 'zh']) {
      const res = core.classifySkillsRpcError({ code: 5031, message: c.input }, lang);
      for (const bad of c.forbidden) {
        assert.ok(
          !res.userMessage.includes(bad),
          `${lang}: 5031 "${c.input}" leaked "${bad}" into "${res.userMessage}"`,
        );
      }
      assert.ok(res.userMessage.includes('1.1.2'), `${lang}: 5031 lost 1.1.2 in "${res.userMessage}"`);
    }
  }

  // Safe paired tags without paths remain verbatim
  assert.equal(
    core.sanitizeCapabilityNoticeText('Revoked [custom-tag]plan[/custom-tag] (1.1.2)'),
    'Revoked [custom-tag]plan[/custom-tag] (1.1.2)',
  );
});

test('R17-P2-5 (Core): constant-width O(n) closing-tag shielding completes collision payloads in linear time with zero corruption', () => {
  // Exact 1,553-char Codex collision payload: literal old sentinel + 768 underscores + 96 space-prefixed [x][/x] pairs
  const collisionPayload = `\uE000CLOSE_TAG_SLASH\uE001${'_'.repeat(768)}${' [x][/x]'.repeat(96)}`;
  assert.equal(collisionPayload.length, 1553);

  const t0 = performance.now();
  const collisionOut = core.sanitizeCapabilityNoticeText(collisionPayload);
  const collisionMs = performance.now() - t0;
  assert.ok(
    collisionMs < 80,
    `1,553-char sentinel collision payload must stay linear (<80ms), took ${collisionMs.toFixed(1)}ms`,
  );
  assert.equal(collisionOut, collisionPayload, 'literal PUA sentinel + paired [x][/x] must round-trip without corruption');

  // Direct PUA escape collision checks (\uE000C, \uE000\uE000, adjacent to matched closing tags)
  const puaEdge = 'Prefix \uE000Cx] and [tag]val\uE000[/tag] and \uE000\uE000 (1.1.2)';
  assert.equal(core.sanitizeCapabilityNoticeText(puaEdge), puaEdge);

  // 30,000-char PUA + paired tags stress input must also stay linear (<200ms)
  const stressPayload = `${'\uE000'.repeat(10_000)}${' [x][/x]'.repeat(2_500)}`;
  const t1 = performance.now();
  const stressOut = core.sanitizeCapabilityNoticeText(stressPayload);
  const stressMs = performance.now() - t1;
  assert.ok(
    stressMs < 200,
    `30,000-char PUA + paired tags stress payload must stay linear (<200ms), took ${stressMs.toFixed(1)}ms`,
  );
  assert.equal(stressOut, stressPayload);
});
