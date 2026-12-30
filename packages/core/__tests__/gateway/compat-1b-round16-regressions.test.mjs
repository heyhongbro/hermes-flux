/**
 * Subtask 1B Round 16 Core regression tests (`R15-P2-3`, `R15-P2-4`, `R15-P2-5`, `R15-P2-6`, `R15-P2-7`, `R15-P2-8`) —
 * R15-P2-3 (reject malformed public_url/clientOrigin: https:bogus, https:///other.example, http://@other.example),
 * R15-P2-4 (reject invalid custom-scheme bracketed IPv6 authorities app://[dead], app://[1:2:3], capacitor://[:::]:8080; preserve canonical IPv6 & explicit :80),
 * R15-P2-5 (strict subject-predicate Origin matcher: reject "Origin verified but credentials invalid", match "Origin validation failed"),
 * R15-P2-6 (machine-readable expiry ws_ticket_expired/token_expired/HTTP 401/401 status -> WS_TICKET_REFRESH_REJECTED),
 * R15-P2-7 (multi-backslash escaped Rich tags stripped cleanly with zero stray backslashes while protecting/redacting Windows paths),
 * R15-P2-8 (closing-tag path exemption restricted strictly to [/tag] without spaces/slashes; [directory: /Client Plans] redacted).
 * (packages/core/__tests__/gateway/compat-1b-round16-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import * as core from '../../dist/index.js';

test('R15-P2-3 & R15-P2-4 (Core): strict HTTP(S) authority pre-check and WHATWG IPv6 validation for custom schemes', () => {
  // R15-P2-3: malformed HTTP(S) URLs that WHATWG new URL() would otherwise silently repair
  for (const malformed of [
    'https:bogus',
    'http:bogus',
    'https:///other.example',
    'http:///other.example',
    'http://@other.example',
    'https://@other.example',
    'http://:@other.example',
    'https://user@other.example',
    'https://other.example\\evil',
    'https://',
    'https://?query=1',
    'https://#frag',
  ]) {
    assert.equal(
      core.resolveValidAdvertisedOrigin(malformed),
      null,
      `resolveValidAdvertisedOrigin must reject "${malformed}"`,
    );
    assert.equal(
      core.resolveObservableClientOrigin(malformed),
      null,
      `resolveObservableClientOrigin must reject "${malformed}"`,
    );
    assert.equal(
      core.isClientOriginMismatched('https://client.example', 'http://127.0.0.1:18712', malformed),
      false,
      `malformed public_url "${malformed}" must NEVER trigger isClientOriginMismatched`,
    );
  }

  // R15-P2-4: invalid custom-scheme bracketed IPv6 / malformed authorities must be rejected & never forwarded
  for (const badCustom of [
    'app://[dead]',
    'app://[1:2:3]',
    'capacitor://[:::]:8080',
    'capacitor://[dead::beef::1]',
    'app://[]',
    'app://[::1]:bad',
    'app://[::1]extra',
    'capacitor://@localhost',
    'capacitor://:@localhost',
    'app://a:b:c',
    'capacitor://localhost:65536',
    'capacitor://localhost\\evil',
  ]) {
    assert.equal(
      core.resolveObservableClientOrigin(badCustom),
      null,
      `resolveObservableClientOrigin must reject invalid custom authority "${badCustom}"`,
    );
    for (const reqPath of ['/api/status', '/api/auth/ws-ticket']) {
      const headers = {};
      core.applyAllowedProxyHeaders(headers, reqPath, { Origin: badCustom });
      assert.equal(
        headers.Origin,
        undefined,
        `applyAllowedProxyHeaders(${reqPath}) must NOT forward invalid Origin "${badCustom}"`,
      );
    }
  }

  // Valid custom-scheme IPv6 and explicit :80 port serialize canonically and ARE forwarded on probe paths
  assert.equal(core.resolveObservableClientOrigin('capacitor://[::1]:8080'), 'capacitor://[::1]:8080');
  assert.equal(core.resolveObservableClientOrigin('APP://[2001:0db8::1]:80/index.html'), 'app://[2001:db8::1]:80');
  assert.equal(core.resolveObservableClientOrigin('capacitor://localhost:80'), 'capacitor://localhost:80');
  assert.equal(core.resolveObservableClientOrigin('https://[::1]:8443/app'), 'https://[::1]:8443');

  const validHeaders = {};
  core.applyAllowedProxyHeaders(validHeaders, '/api/status', { Origin: 'CAPACITOR://[::1]:8080/home' });
  assert.equal(validHeaders.Origin, 'capacitor://[::1]:8080');
});

test('R15-P2-5 & R15-P2-6 (Core): strict subject-predicate Origin matcher and machine-readable expiry/401 preservation', () => {
  // R15-P2-5: neutral/passed Origin checks paired with credential/account errors MUST return false
  for (const innocent of [
    'Origin verified but credentials invalid',
    'Origin check passed and credentials invalid',
    'Origin validation passed; account disabled',
    'Host verified, however password rejected',
    'CSRF verified but credentials invalid',
    'Invalid credentials. Origin verified.',
    'Origin check passed; user disabled.',
  ]) {
    assert.equal(
      core.isOriginRejectionDetailText(innocent),
      false,
      `isOriginRejectionDetailText must return false for "${innocent}"`,
    );
    assert.equal(
      core.isOriginRejectionHttpError(403, innocent),
      false,
      `isOriginRejectionHttpError(403) must return false for "${innocent}"`,
    );
  }

  // R15-P2-5: affirmative Origin validation failure phrases MUST return true
  for (const affirmative of [
    'Origin validation failed',
    'Origin check failed',
    'Origin verification failed',
    'HTTP 403: origin_validation_failed',
    'HTTP 403: origin_rejected',
    'HTTP 403: origin_denied',
    'Origin header is not allowed',
    'Untrusted websocket origin',
    'Invalid request host',
    'Host mismatch',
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
  }

  // Refresh 403 with "Origin validation failed" -> WS_ORIGIN_REJECTED
  const originFailedDecision = core.classifyWsHandshakeRejection({
    close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, status: 200, authRequired: true },
    priorRetryCount: 1,
    ticketRefreshStatus: 403,
    ticketRefreshDetail: 'Origin validation failed',
  });
  assert.equal(originFailedDecision.diagnosticCode, 'WS_ORIGIN_REJECTED');

  // R15-P2-6: machine-readable expiry reasons & explicit 401 status MUST override freshTicketRejected 1006 inference
  for (const expiryCase of [
    { close: { code: 1006, reason: 'ws_ticket_expired' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: 'ticket_expired' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: 'token_expired' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: 'session_expired' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: 'auth_expired' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: 'invalid_ticket' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: 'HTTP 401' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: '401 Unauthorized' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: 'status: 401' }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: '', httpStatus: 401 }, statusProbe: { ok: true, status: 200, authRequired: true } },
    { close: { code: 1006, reason: '' }, statusProbe: { ok: true, status: 401, authRequired: true } },
  ]) {
    const dec = core.classifyWsHandshakeRejection({
      close: {
        ...expiryCase.close,
        wasConnected: false,
        isRelayRoute: false,
        isLoopbackRoute: true,
      },
      statusProbe: expiryCase.statusProbe,
      priorRetryCount: 1,
      freshTicketRejected: true,
    });
    assert.equal(
      dec.diagnosticCode,
      'WS_TICKET_REFRESH_REJECTED',
      `explicit auth/expiry ${JSON.stringify(expiryCase)} must remain WS_TICKET_REFRESH_REJECTED`,
    );
    assert.equal(dec.shouldPromptReLogin, true);
  }

  // Ambiguous empty-reason 1006 after fresh ticket with healthy 200 status still classifies as WS_ORIGIN_REJECTED
  const ambiguous = core.classifyWsHandshakeRejection({
    close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, status: 200, authRequired: true },
    priorRetryCount: 1,
    freshTicketRejected: true,
  });
  assert.equal(ambiguous.diagnosticCode, 'WS_ORIGIN_REJECTED');
});

test('R15-P2-7 & R15-P2-8 (Core): multi-backslash Rich cleanup, Windows path protection, and strict closing-tag path redaction', () => {
  // R15-P2-7: single, double, and triple backslash runs before allowlisted Rich tags leave zero stray backslashes
  assert.equal(
    core.stripRichMarkupTags('\\\\[bold red]Not installed:\\\\[/] \\\\\\[dim]warn\\\\\\[/dim]'),
    'Not installed: warn',
    'double/triple backslash escapes before allowlisted Rich tags must leave zero stray backslashes',
  );
  for (const lang of ['en', 'zh']) {
    const res = core.classifySkillsRpcError(
      {
        code: 5031,
        message: '\\\\[bold red]Not installed:\\\\[/] revoked by policy (1.1.2)',
      },
      lang,
    );
    assert.ok(!res.userMessage.includes('\\'), `${lang}: 5031 message leaked backslash: ${res.userMessage}`);
    assert.ok(!res.userMessage.includes('[bold red]') && !res.userMessage.includes('[/]'));
    assert.ok(res.userMessage.includes('Not installed:') && res.userMessage.includes('1.1.2'));
  }

  // Windows paths containing allowlisted tag names like [red] MUST stay intact in stripRichMarkupTags & be redacted in sanitizeCapabilityNoticeText
  for (const winPath of [
    'C:\\[red]\\secret',
    'C:\\Users\\Alice\\[red]\\secret',
    '\\\\fileserver\\share\\[red]\\secret',
    '"C:\\Users\\Sample User\\[red]\\secret"',
  ]) {
    assert.equal(
      core.stripRichMarkupTags(winPath),
      winPath,
      `stripRichMarkupTags must protect Windows path "${winPath}"`,
    );
    const sanitized = core.sanitizeCapabilityNoticeText(`Revoked at ${winPath} (1.1.2)`);
    assert.ok(!sanitized.includes('secret') && !sanitized.includes('Alice') && !sanitized.includes('fileserver') && !sanitized.includes('Sample'), `Windows path leaked in "${sanitized}"`);
    assert.ok(sanitized.includes('1.1.2'), `version 1.1.2 lost in "${sanitized}"`);
  }

  // Linear-time guard on 30,000 backslashes
  const t0 = performance.now();
  const bsOut = core.stripRichMarkupTags('\\'.repeat(30_000));
  assert.equal(bsOut.length, 30_000);
  assert.ok(performance.now() - t0 < 200, 'stripRichMarkupTags must run in linear time on repeated backslashes');

  // R15-P2-8: bracketed diagnostic paths MUST be redacted while genuine closing tags stay intact
  for (const pathCase of [
    'Revoked [directory: /Client Plans] (1.1.2)',
    'Revoked [/Client Plans] (1.1.2)',
    'Revoked [/home/user/secret] (1.1.2)',
  ]) {
    const clean = core.sanitizeCapabilityNoticeText(pathCase);
    assert.ok(
      !clean.includes('Client') && !clean.includes('Plans') && !clean.includes('/home') && !clean.includes('secret'),
      `"${pathCase}" leaked path into "${clean}"`,
    );
    assert.ok(clean.includes('1.1.2'), `"${pathCase}" lost version 1.1.2 in "${clean}"`);

    for (const lang of ['en', 'zh']) {
      const classified = core.classifySkillsRpcError({ code: 5031, message: pathCase }, lang);
      assert.ok(
        !classified.userMessage.includes('Client') && !classified.userMessage.includes('Plans') && !classified.userMessage.includes('secret'),
        `${lang}: 5031 "${pathCase}" leaked path into "${classified.userMessage}"`,
      );
      assert.ok(classified.userMessage.includes('1.1.2'));
    }
  }

  // Genuine non-Rich closing tag (no spaces, no extra slashes) remains preserved
  assert.equal(
    core.sanitizeCapabilityNoticeText('Revoked [custom-tag]plan[/custom-tag] (1.1.2)'),
    'Revoked [custom-tag]plan[/custom-tag] (1.1.2)',
  );
  assert.equal(
    core.sanitizeCapabilityNoticeText('Revoked [custom-tag] at /home/user/secret (1.1.2)'),
    'Revoked [custom-tag] (1.1.2)',
  );
});
