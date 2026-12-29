/**
 * Subtask 1B Round 17 Core regression tests (`R16-P2-4`, `R16-P2-5`) —
 * R16-P2-4 (compound CSRF failure phrases like "CSRF token validation failed" & quoted Origin refusals like
 *           'Origin "null" not allowed' match while preserving neutral credential controls),
 * R16-P2-5 (unmatched closing tags like [/ClientPlans] and [/b] are redacted as paths while matched
 *           [custom-tag]plan[/custom-tag] survives in linear time).
 * (packages/core/__tests__/gateway/compat-1b-round17-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import * as core from '../../dist/index.js';

test('R16-P2-4 (Core): compound CSRF validation failures and quoted Origin/Host refusals match while neutral controls stay false', () => {
  for (const affirmative of [
    'CSRF token validation failed',
    'CSRF header mismatch',
    'CSRF token is invalid',
    'CSRF protection violation',
    'Origin "null" not allowed',
    "Origin 'https://other.example' is not allowed",
    'Origin header "null" rejected',
    'Host "bad.example" not allowed',
    'Origin value "https://evil.test" is forbidden',
  ]) {
    assert.equal(
      core.isOriginRejectionDetailText(affirmative),
      true,
      `isOriginRejectionDetailText must match "${affirmative}"`,
    );
    assert.equal(
      core.isOriginRejectionHttpError(403, affirmative),
      true,
      `isOriginRejectionHttpError(403) must match "${affirmative}"`,
    );

    const refreshDecision = core.classifyWsHandshakeRejection({
      close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
      statusProbe: { ok: true, status: 200, authRequired: true },
      priorRetryCount: 1,
      ticketRefreshStatus: 403,
      ticketRefreshDetail: affirmative,
    });
    assert.equal(
      refreshDecision.diagnosticCode,
      'WS_ORIGIN_REJECTED',
      `refresh 403 "${affirmative}" must classify as WS_ORIGIN_REJECTED`,
    );

    const statusFallback = core.classifyWsHandshakeRejection({
      close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
      statusProbe: { ok: false, status: 403, authRequired: true, errorMessage: affirmative },
      priorRetryCount: 0,
    });
    assert.equal(
      statusFallback.diagnosticCode,
      'WS_ORIGIN_REJECTED',
      `status fallback 403 "${affirmative}" must classify as WS_ORIGIN_REJECTED`,
    );
  }

  for (const innocent of [
    'Origin verified but credentials invalid',
    'Origin "https://app.example" verified but credentials invalid',
    'Invalid credentials. Origin verified.',
    'Origin check passed and credentials invalid',
    'Origin check passed; user disabled.',
    'CSRF verified but credentials invalid',
    'CSRF token verified; credentials invalid',
    'CSRF check passed; user disabled.',
  ]) {
    assert.equal(
      core.isOriginRejectionDetailText(innocent),
      false,
      `isOriginRejectionDetailText must return false for neutral "${innocent}"`,
    );
    assert.equal(
      core.isOriginRejectionHttpError(403, innocent),
      false,
      `isOriginRejectionHttpError(403) must return false for neutral "${innocent}"`,
    );
  }
});

test('R16-P2-5 (Core): unmatched closing tags [/ClientPlans] and [/b] are redacted while matched [custom-tag]...[/custom-tag] survives in linear time', () => {
  for (const leakCase of [
    { input: 'Revoked from directory [/ClientPlans] (1.1.2)', forbidden: ['ClientPlans', '/ClientPlans'] },
    { input: 'Revoked [a] [/b] (1.1.2)', forbidden: ['/b', '[/b]'] },
  ]) {
    const clean = core.sanitizeCapabilityNoticeText(leakCase.input);
    for (const token of leakCase.forbidden) {
      assert.ok(!clean.includes(token), `"${leakCase.input}" leaked "${token}" into "${clean}"`);
    }
    assert.ok(clean.includes('1.1.2'), `"${leakCase.input}" lost 1.1.2 in "${clean}"`);

    for (const lang of ['en', 'zh']) {
      const classified = core.classifySkillsRpcError({ code: 5031, message: leakCase.input }, lang);
      for (const token of leakCase.forbidden) {
        assert.ok(
          !classified.userMessage.includes(token),
          `${lang}: 5031 "${leakCase.input}" leaked "${token}" into "${classified.userMessage}"`,
        );
      }
      assert.ok(classified.userMessage.includes('1.1.2'), `${lang}: 5031 lost 1.1.2 in "${classified.userMessage}"`);
    }
  }

  // Matched custom tag pair survives intact
  assert.equal(
    core.sanitizeCapabilityNoticeText('Revoked [custom-tag]plan[/custom-tag] (1.1.2)'),
    'Revoked [custom-tag]plan[/custom-tag] (1.1.2)',
  );
  // Matched custom tag pair + unmatched standalone [/ClientPlans] keeps matched pair and redacts unmatched path
  const mixed = core.sanitizeCapabilityNoticeText('Revoked [custom-tag]plan[/custom-tag] and [/ClientPlans] (1.1.2)');
  assert.ok(mixed.includes('[custom-tag]plan[/custom-tag]'), `matched pair lost in "${mixed}"`);
  assert.ok(!mixed.includes('ClientPlans'), `unmatched path leaked in "${mixed}"`);
  assert.ok(mixed.includes('1.1.2'), `version 1.1.2 lost in "${mixed}"`);

  // Linear-time guard on 30,000 brackets / repeated tags
  const t0 = performance.now();
  core.sanitizeCapabilityNoticeText('['.repeat(30_000));
  core.sanitizeCapabilityNoticeText('[a]'.repeat(10_000));
  core.sanitizeCapabilityNoticeText('[/a]'.repeat(10_000));
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 250, `matched-tag shielding must remain linear-time, took ${elapsedMs.toFixed(1)}ms`);
});
