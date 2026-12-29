/**
 * Subtask 1B Round 14 regression tests (Salt Lake City VPS Live Findings) —
 * VPS-1B-10 (P2: strip allowlisted Python Rich CLI markup tags before path sanitization so real
 *   v1.1.2 code 5031 revoked skill errors preserve full reason without [bold red]/[/] artifacts
 *   or truncation while keeping IPv6 brackets and non-Rich brackets intact),
 * VPS-1B-06 (P1: HTTP 403 origin/public_url helper, pre-dial WS_ORIGIN_REJECTED latch on auth
 *   origin rejection, post-fresh-ticket-200 pre-accept 1006 -> WS_ORIGIN_REJECTED vs 401 and
 *   non-origin 403 -> WS_TICKET_REFRESH_REJECTED).
 * (packages/core/__tests__/gateway/compat-1b-round14-regressions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import * as core from '../../dist/index.js';

const REAL_V112_REVOKED_ERROR =
  "[bold red]Not installed:[/] 'aaronspencer649/drizzle-deployment-graphql-deployment-kit' is on the revoked skills list: Named by public researchers as part of the December 2026 malicious skills campaign (listed 2026-12-23). --force and --yes do not override this.";

const REAL_UPSTREAM_ORIGIN_403_DETAIL =
  "Cookie-authenticated writes must come from the Webapp's own origin. Behind a reverse proxy, set webapp.public_url to the URL the browser uses.";

function flushMicrotasks(rounds = 8) {
  let p = Promise.resolve();
  for (let i = 0; i < rounds; i += 1) {
    p = p.then(() => undefined);
  }
  return p;
}

function createFakeSocketHarness() {
  const created = [];
  const socketFactory = (url) => {
    const sock = {
      url,
      readyState: 0,
      closed: false,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send() {},
      close(code = 1000, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
      emitOpen() {
        this.readyState = 1;
        this.onopen?.();
      },
      emitClose(code, reason = '') {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.({ code, reason });
      },
    };
    created.push(sock);
    return sock;
  };
  return { created, socketFactory };
}

test('VPS-1B-10 (Core): stripRichMarkupTags + sanitizeCapabilityNoticeText clean real v1.1.2 code 5031 revoked error in zh-CN & en-US without stripping IPv6 or non-Rich brackets', () => {
  assert.equal(
    typeof core.stripRichMarkupTags,
    'function',
    'core must export stripRichMarkupTags',
  );

  // Strict allowlist: Rich tags stripped; IPv6 brackets and arbitrary brackets preserved
  assert.equal(
    core.stripRichMarkupTags('[bold red]Not installed:[/] [dim]reason[/dim] [bright_yellow on_black]alert[/bright_yellow]'),
    'Not installed: reason alert',
  );
  assert.equal(
    core.stripRichMarkupTags('Host [::1] and [fe80::1%eth0] version [1.1.2] [custom-tag]'),
    'Host [::1] and [fe80::1%eth0] version [1.1.2] [custom-tag]',
    'stripRichMarkupTags must NEVER strip IPv6 brackets or non-Rich bracketed text',
  );

  // sanitizeCapabilityNoticeText still redacts IPv6 and paths wrapped in Rich tags
  const ipv6Sanitized = core.sanitizeCapabilityNoticeText('[bold red]Blocked [::1] and [fe80::1%eth0][/]');
  assert.ok(!ipv6Sanitized.includes('[bold red]') && !ipv6Sanitized.includes('[/]'));
  assert.ok(!ipv6Sanitized.includes('::1') && !ipv6Sanitized.includes('fe80'), `IPv6 leaked: ${ipv6Sanitized}`);
  const wrappedPathSanitized = core.sanitizeCapabilityNoticeText('Revoked "[bold red]/home/user/private/skill[/]" (1.1.2)');
  assert.ok(!wrappedPathSanitized.includes('/home/user') && !wrappedPathSanitized.includes('private'));
  assert.ok(wrappedPathSanitized.includes('1.1.2'));

  // Exact real v1.1.2 code 5031 revoked skill error across both locales
  for (const lang of ['en', 'zh']) {
    const classified = core.classifySkillsRpcError(
      { code: 5031, message: REAL_V112_REVOKED_ERROR },
      lang,
    );
    assert.equal(classified.channel, 'rpc');
    assert.equal(classified.kind, 'skill-revoked');
    assert.equal(classified.rpcCode, 5031);
    assert.equal(classified.capabilityReason, 'backend-disabled');
    assert.ok(!classified.userMessage.includes('[bold red]'), `${lang}: leaked [bold red] in ${classified.userMessage}`);
    assert.ok(!classified.userMessage.includes('[/]'), `${lang}: leaked [/] in ${classified.userMessage}`);
    assert.ok(
      classified.userMessage.includes('revoked skills list'),
      `${lang}: truncated revocation reason in ${classified.userMessage}`,
    );
    assert.ok(
      classified.userMessage.includes('December 2026 malicious skills campaign'),
      `${lang}: missing campaign detail in ${classified.userMessage}`,
    );
    assert.ok(
      classified.userMessage.includes('aaronspencer649/drizzle-deployment-graphql-deployment-kit'),
      `${lang}: missing skill slug in ${classified.userMessage}`,
    );
  }
});

test('VPS-1B-06 (Core): isOriginRejectionHttpError, post-fresh-ticket 1006 -> WS_ORIGIN_REJECTED, 401/non-origin-403 -> WS_TICKET_REFRESH_REJECTED, and pre-dial auth origin latch', async () => {
  assert.equal(
    typeof core.isOriginRejectionHttpError,
    'function',
    'core must export isOriginRejectionHttpError',
  );

  // HTTP 403 origin-rejection detection matrix
  assert.equal(core.isOriginRejectionHttpError(403, REAL_UPSTREAM_ORIGIN_403_DETAIL), true);
  assert.equal(core.isOriginRejectionHttpError(403, 'HTTP 403: CSRF check failed'), true);
  assert.equal(core.isOriginRejectionHttpError(403, 'HTTP 403: set webapp.public_url'), true);
  assert.equal(core.isOriginRejectionHttpError(403, 'HTTP 403 Forbidden'), false);
  assert.equal(core.isOriginRejectionHttpError(401, REAL_UPSTREAM_ORIGIN_403_DETAIL), false);
  assert.equal(core.isOriginRejectionHttpError(200, REAL_UPSTREAM_ORIGIN_403_DETAIL), false);

  // Classifier: fresh-ticket-200 followed by pre-accept 1006 with healthy GET /api/status 200 -> WS_ORIGIN_REJECTED
  const postFreshTicketDecision = core.classifyWsHandshakeRejection({
    close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, status: 200, authRequired: true },
    priorRetryCount: 1,
    freshTicketRejected: true,
  });
  assert.equal(postFreshTicketDecision.cause, 'origin-rejected');
  assert.equal(postFreshTicketDecision.diagnosticCode, 'WS_ORIGIN_REJECTED');
  assert.equal(postFreshTicketDecision.shouldStopAutoReconnect, true);
  assert.equal(postFreshTicketDecision.shouldPromptReLogin, false);
  assert.equal(postFreshTicketDecision.shouldPromptLaunchToken, false);

  // Classifier: ws-ticket refresh 403 WITH origin detail -> WS_ORIGIN_REJECTED
  const refreshOrigin403 = core.classifyWsHandshakeRejection({
    close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, status: 200, authRequired: true },
    priorRetryCount: 1,
    ticketRefreshStatus: 403,
    ticketRefreshDetail: REAL_UPSTREAM_ORIGIN_403_DETAIL,
  });
  assert.equal(refreshOrigin403.cause, 'origin-rejected');
  assert.equal(refreshOrigin403.diagnosticCode, 'WS_ORIGIN_REJECTED');
  assert.equal(refreshOrigin403.shouldPromptReLogin, false);

  // Classifier controls: ws-ticket refresh 401 and non-origin 403 stay WS_TICKET_REFRESH_REJECTED
  const refresh401 = core.classifyWsHandshakeRejection({
    close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, status: 200, authRequired: true },
    priorRetryCount: 1,
    ticketRefreshStatus: 401,
  });
  assert.equal(refresh401.cause, 'gated-ticket-expired');
  assert.equal(refresh401.diagnosticCode, 'WS_TICKET_REFRESH_REJECTED');
  assert.equal(refresh401.shouldPromptReLogin, true);

  const refreshNonOrigin403 = core.classifyWsHandshakeRejection({
    close: { code: 1006, reason: '', wasConnected: false, isRelayRoute: false, isLoopbackRoute: true },
    statusProbe: { ok: true, status: 200, authRequired: true },
    priorRetryCount: 1,
    ticketRefreshStatus: 403,
    ticketRefreshDetail: 'HTTP 403 Forbidden',
  });
  assert.equal(refreshNonOrigin403.cause, 'gated-ticket-expired');
  assert.equal(refreshNonOrigin403.diagnosticCode, 'WS_TICKET_REFRESH_REJECTED');
  assert.equal(refreshNonOrigin403.shouldPromptReLogin, true);

  // Pool: pre-dial authenticateGateway originRejected:true latches WS_ORIGIN_REJECTED with 0 sockets
  const hPreDial = createFakeSocketHarness();
  const poolPreDial = new core.GatewayConnectionPool({
    socketFactory: hPreDial.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => ({
      ok: false,
      authError: true,
      originRejected: true,
      message: 'HTTP 403',
    }),
  });
  poolPreDial.addGateway({ id: 'gw-origin-predial', name: 'OriginPre', url: 'http://127.0.0.1:18712' });
  await poolPreDial.connectGateway('gw-origin-predial');
  assert.equal(hPreDial.created.length, 0, 'pre-dial origin rejection must open 0 sockets');
  assert.equal(poolPreDial.getSlot('gw-origin-predial').phase, 'offline');
  assert.equal(
    poolPreDial.getSlot('gw-origin-predial').handshakeRejection?.diagnosticCode,
    'WS_ORIGIN_REJECTED',
  );
  assert.equal(poolPreDial.getSlot('gw-origin-predial').handshakeRejection?.shouldPromptReLogin, false);
  await poolPreDial.wakeSlot('gw-origin-predial', 'online');
  assert.equal(hPreDial.created.length, 0, 'wakeSlot(online) must keep pre-dial WS_ORIGIN_REJECTED latched');
  poolPreDial.disconnectAll();

  // Pool: fresh ws-ticket 200 followed by 2nd pre-open 1006 with GET /api/status 200 -> WS_ORIGIN_REJECTED
  const hPostFresh = createFakeSocketHarness();
  const poolPostFresh = new core.GatewayConnectionPool({
    socketFactory: hPostFresh.socketFactory,
    enableHeartbeat: false,
    enableLifecycleWake: false,
    enableColdStartRetry: false,
    authenticateGateway: async () => ({
      ok: true,
      ticket: 'tk-initial',
      version: '1.1.2',
      authRequired: true,
      statusVerified: true,
    }),
    inspectHandshakeRejection: async () => ({ ok: true, status: 200, authRequired: true }),
    refreshWsTicket: async () => ({ ok: true, status: 200, ticket: 'tk-fresh' }),
  });
  poolPostFresh.addGateway({ id: 'gw-origin-postfresh', name: 'OriginPost', url: 'http://127.0.0.1.nip.io:18712' });
  await poolPostFresh.connectGateway('gw-origin-postfresh');
  assert.equal(hPostFresh.created.length, 1);
  hPostFresh.created[0].emitClose(1006, '');
  await flushMicrotasks();
  assert.equal(hPostFresh.created.length, 2);
  hPostFresh.created[1].emitClose(1006, '');
  await flushMicrotasks();
  assert.equal(poolPostFresh.getSlot('gw-origin-postfresh').phase, 'offline');
  assert.equal(
    poolPostFresh.getSlot('gw-origin-postfresh').handshakeRejection?.diagnosticCode,
    'WS_ORIGIN_REJECTED',
  );
  await poolPostFresh.wakeSlot('gw-origin-postfresh', 'online');
  assert.equal(hPostFresh.created.length, 2, 'wakeSlot(online) must keep post-fresh-ticket WS_ORIGIN_REJECTED latched');
  poolPostFresh.disconnectAll();
});
