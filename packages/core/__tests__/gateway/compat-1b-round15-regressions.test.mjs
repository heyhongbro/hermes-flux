/**
 * Subtask 1B Round 15 Core regression tests (All 7 Codex Round 14 Findings) —
 * R14-P1-2 (deadline-aware byte-bounded HTTP 403 body reader aborts & cancels stalled streams),
 * R14-P1-3 (valid reverse-proxy public_url matching & malformed public_url treated as absent),
 * R14-P2-4 (affirmative Origin rejection matching; innocent "Origin verified" 403s do NOT latch),
 * R14-P2-5 (freshTicketRejected inference restricted to ambiguous pre-open 1006, preserving 4401),
 * R14-P2-6 (explicit validation & serialization of authority-bearing capacitor:// and app:// origins),
 * R14-P2-7 (allowlisted Rich named closing tags + escaped Rich literals with zero stray backslashes).
 * (packages/core/__tests__/gateway/compat-1b-round15-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import * as core from '../../dist/index.js';

const REAL_V112_REVOKED_ERROR =
  "[bold red]Not installed:[/] 'aaronspencer649/drizzle-deployment-graphql-deployment-kit' is on the revoked skills list: Named by public researchers as part of the December 2026 malicious skills campaign (listed 2026-12-23). --force and --yes do not override this.";

test('R14-P1-3 & R14-P2-6 (Core): custom-scheme capacitor/app origin serialization, reverse-proxy public_url matching, and malformed public_url safety', () => {
  // R14-P2-6: authority-bearing capacitor:// and app:// serialize explicitly; opaque/malformed rejected
  assert.equal(core.resolveObservableClientOrigin('capacitor://localhost'), 'capacitor://localhost');
  assert.equal(core.resolveObservableClientOrigin('app://localhost'), 'app://localhost');
  assert.equal(
    core.resolveObservableClientOrigin('CAPACITOR://LocalHost:8080/app/index.html'),
    'capacitor://localhost:8080',
  );
  assert.equal(core.resolveObservableClientOrigin('APP://My-Host.local:443'), 'app://my-host.local:443');

  for (const invalid of [
    'capacitor:localhost',
    'capacitor:///path',
    'capacitor://user@localhost',
    'capacitor://',
    'app://',
    'app://user:pass@localhost',
    'capacitor://local host',
    'app://localhost:99999',
    'app://localhost:0',
    'file:///Users/demo/index.html',
    'null',
  ]) {
    assert.equal(
      core.resolveObservableClientOrigin(invalid),
      null,
      `resolveObservableClientOrigin must reject "${invalid}"`,
    );
  }

  // R14-P1-3: valid reverse-proxy origin matching public_url MUST NOT mismatch due to loopback endpoint
  assert.equal(
    core.isClientOriginMismatched(
      'https://app.example',
      'http://127.0.0.1:18712',
      'https://app.example',
    ),
    false,
    'valid reverse-proxy clientOrigin matching public_url must NOT be flagged as mismatched',
  );
  // Malformed public_url treated as absent -> must NOT lock out
  assert.equal(
    core.isClientOriginMismatched(
      'http://127.0.0.1:18712',
      'http://127.0.0.1:18712',
      'bogus',
    ),
    false,
    'malformed public_url "bogus" must be treated as absent',
  );
  assert.equal(
    core.isClientOriginMismatched('https://app.example', 'http://127.0.0.1:18712', 'javascript:alert(1)'),
    false,
    'non-http(s) malformed public_url must be treated as absent',
  );
  // Genuine mismatch against valid public_url (including capacitor:// and app://) -> true
  assert.equal(
    core.isClientOriginMismatched(
      'capacitor://localhost',
      'http://127.0.0.1.nip.io:18712',
      'http://127.0.0.1.nip.io:18712',
    ),
    true,
    'capacitor://localhost must mismatch conflicting public_url',
  );
  assert.equal(
    core.isClientOriginMismatched(
      'app://localhost',
      'http://127.0.0.1.nip.io:18712',
      'http://127.0.0.1.nip.io:18712',
    ),
    true,
    'app://localhost must mismatch conflicting public_url',
  );
});

test('R14-P2-4 & R14-P2-5 (Core): affirmative Origin rejection signatures ignore innocent policy text, and freshTicketRejected only applies to ambiguous pre-open 1006', () => {
  // R14-P2-4: innocent policy text containing "origin" must NEVER trigger Origin rejection
  for (const innocent of [
    'Invalid credentials. Origin verified.',
    'Origin check passed; user disabled.',
    'CSRF check passed; user disabled.',
    'Account disabled by original administrator.',
    'HTTP 403 Forbidden',
  ]) {
    assert.equal(
      core.isOriginRejectionHttpError(403, innocent),
      false,
      `innocent 403 "${innocent}" must NOT trigger isOriginRejectionHttpError`,
    );

    const probeDecision = core.classifyWsHandshakeRejection({
      close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
      statusProbe: { ok: false, status: 403, authRequired: true, errorMessage: innocent },
      priorRetryCount: 0,
    });
    assert.notEqual(
      probeDecision.diagnosticCode,
      'WS_ORIGIN_REJECTED',
      `probeError "${innocent}" must NOT latch WS_ORIGIN_REJECTED`,
    );

    const refreshDecision = core.classifyWsHandshakeRejection({
      close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
      statusProbe: { ok: true, status: 200, authRequired: true },
      priorRetryCount: 1,
      ticketRefreshStatus: 403,
      ticketRefreshDetail: innocent,
    });
    assert.equal(
      refreshDecision.diagnosticCode,
      'WS_TICKET_REFRESH_REJECTED',
      `refresh 403 "${innocent}" must preserve WS_TICKET_REFRESH_REJECTED`,
    );
    assert.equal(refreshDecision.shouldPromptReLogin, true);
  }

  // Affirmative Origin/CSRF signatures still match
  for (const affirmative of [
    "Cookie-authenticated writes must come from the Webapp's own origin. Behind a reverse proxy, set webapp.public_url to the URL the browser uses.",
    'HTTP 403: origin_not_allowed',
    'HTTP 403: origin_mismatch',
    'HTTP 403: disallowed_origin',
    'HTTP 403: forbidden_origin',
    'HTTP 403: invalid_host',
    'HTTP 403: Cross-origin write blocked',
    'HTTP 403: Origin rejected by proxy',
    'HTTP 403: CSRF check failed',
    'HTTP 403: Invalid CSRF token',
  ]) {
    assert.equal(
      core.isOriginRejectionHttpError(403, affirmative),
      true,
      `affirmative 403 "${affirmative}" must trigger isOriginRejectionHttpError`,
    );
  }

  // R14-P2-5: explicit ticket expiry (4401 / 4001 / explicit ticket-expired reason) overrides freshTicketRejected
  for (const explicitClose of [
    { code: 4401, reason: 'ticket expired' },
    { code: 4401, reason: '' },
    { code: 1006, reason: 'ticket expired' },
  ]) {
    const dec = core.classifyWsHandshakeRejection({
      close: {
        ...explicitClose,
        wasConnected: false,
        isRelayRoute: false,
        isLoopbackRoute: true,
      },
      statusProbe: { ok: true, status: 200, authRequired: true },
      priorRetryCount: 1,
      freshTicketRejected: true,
    });
    assert.equal(
      dec.diagnosticCode,
      'WS_TICKET_REFRESH_REJECTED',
      `explicit close ${JSON.stringify(explicitClose)} must remain WS_TICKET_REFRESH_REJECTED`,
    );
    assert.equal(dec.shouldPromptReLogin, true);
  }

  // Ambiguous pre-open 1006 after fresh-ticket refresh with healthy 200 status still classifies as WS_ORIGIN_REJECTED
  const ambiguous = core.classifyWsHandshakeRejection({
    close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, status: 200, authRequired: true },
    priorRetryCount: 1,
    freshTicketRejected: true,
  });
  assert.equal(ambiguous.diagnosticCode, 'WS_ORIGIN_REJECTED');
  assert.equal(ambiguous.shouldPromptReLogin, false);
});

test('R14-P2-7 (Core): Rich closing-tag allowlist preserves [custom-tag]...[/custom-tag], strips escaped Rich literals cleanly, and runs in linear time', () => {
  // Non-allowlisted closing tag preserved verbatim
  assert.equal(
    core.stripRichMarkupTags('[custom-tag]plan[/custom-tag]'),
    '[custom-tag]plan[/custom-tag]',
    'named non-allowlisted closing tag [/custom-tag] must NOT be stripped',
  );
  assert.equal(
    core.sanitizeCapabilityNoticeText('[custom-tag]plan[/custom-tag] (1.1.2)'),
    '[custom-tag]plan[/custom-tag] (1.1.2)',
  );

  // Allowlisted named closing tags + anonymous reset stripped
  assert.equal(
    core.stripRichMarkupTags('[bold red]Not installed:[/bold red] [dim]detail[/dim] [cyan]ok[/]'),
    'Not installed: detail ok',
  );

  // Escaped allowlisted Rich literals leave ZERO stray backslashes
  assert.equal(
    core.stripRichMarkupTags('\\[bold red]Not installed:\\[/] \\[dim]warn\\[/dim]'),
    'Not installed: warn',
    'escaped allowlisted Rich tags must leave zero stray backslashes',
  );
  assert.equal(
    core.sanitizeCapabilityNoticeText('\\[bold red]Not installed:\\[/] policy blocked (1.1.2)'),
    'Not installed: policy blocked (1.1.2)',
  );

  // IPv6, safe labels, Windows paths, and real v1.1.2 5031 error stay intact/redacted
  assert.equal(
    core.stripRichMarkupTags('IP [::1] [fe80::1%eth0] ver [1.1.2]'),
    'IP [::1] [fe80::1%eth0] ver [1.1.2]',
  );
  const winRedacted = core.sanitizeCapabilityNoticeText('Revoked at C:\\Users\\Sample\\secret (1.1.2)');
  assert.ok(!winRedacted.includes('Sample') && !winRedacted.includes('secret') && winRedacted.includes('1.1.2'));
  for (const lang of ['en', 'zh']) {
    const res = core.classifySkillsRpcError({ code: 5031, message: REAL_V112_REVOKED_ERROR }, lang);
    assert.ok(!res.userMessage.includes('[bold red]') && !res.userMessage.includes('[/]'));
    assert.ok(res.userMessage.includes('revoked skills list') && res.userMessage.includes('December 2026 malicious skills campaign'));
  }

  // Linear-time safety on 30,000 repeated brackets
  const t0 = performance.now();
  const resBrackets = core.stripRichMarkupTags('['.repeat(30_000));
  const resTokens = core.stripRichMarkupTags('[bold '.repeat(15_000));
  const elapsedMs = performance.now() - t0;
  assert.equal(resBrackets.length, 30_000);
  assert.equal(resTokens.length, 90_000);
  assert.ok(elapsedMs < 200, `stripRichMarkupTags must run in linear time, took ${elapsedMs.toFixed(1)}ms`);
});

test('R14-P1-2 (Core): buildGatewayAuthHttpFailureResult aborts and cancels stalled HTTP 403 partial-JSON stream within deadline', { timeout: 2_500 }, async () => {
  let activeRes = null;
  let resolveStreamClosed;
  const streamClosedPromise = new Promise((resolve) => {
    resolveStreamClosed = resolve;
  });
  let streamClosed = false;
  const server = http.createServer((req, res) => {
    activeRes = res;
    res.writeHead(403, { 'content-type': 'application/json' });
    res.write('{"detail":"Cookie-authenticated');
    req.on('close', () => {
      streamClosed = true;
      resolveStreamClosed();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/ws-ticket`, {
      method: 'POST',
    });
    const start = performance.now();
    const guard = AbortSignal.timeout(1_200);
    const authResult = await Promise.race([
      core.buildGatewayAuthHttpFailureResult(res, 'ticket', 12, 'en', {
        timeoutMs: 180,
      }),
      new Promise((_, reject) => {
        guard.addEventListener(
          'abort',
          () => reject(new assert.AssertionError({ message: 'stalled 403 body hung past 1200ms guard' })),
          { once: true },
        );
      }),
    ]);
    const elapsedMs = performance.now() - start;
    assert.ok(elapsedMs < 1_200, `stalled 403 body must settle near 180ms deadline, took ${elapsedMs.toFixed(0)}ms`);
    assert.equal(authResult.ok, false);
    assert.equal(authResult.authError, true);
    assert.notEqual(authResult.originRejected, true, 'aborted partial 403 body must return originRejected=false');
    await Promise.race([
      streamClosedPromise,
      new Promise((_, reject) => {
        AbortSignal.timeout(500).addEventListener(
          'abort',
          () => reject(new assert.AssertionError({ message: 'aborted stalled 403 stream was not closed' })),
          { once: true },
        );
      }),
    ]);
    assert.equal(streamClosed, true, 'aborted stalled 403 stream must be cancelled/closed');
  } finally {
    activeRes?.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
});
