import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRelayInstallTargetKey,
  classifyRelayEnrollError,
  createCheckFailedPluginUpdateState,
  createCheckingPluginUpdateState,
  createNotInstalledPluginUpdateState,
  createRelayAccountClient,
  evaluateGatewayRelayAccess,
  isDirectRelayInstallEligible,
  isPluginStatusDisabled,
  isPublicCleartextGatewayUrl,
} from '../../dist/index.js';

test('buildRelayInstallTargetKey prioritizes installId, then normalized direct URL, then id', () => {
  assert.equal(
    buildRelayInstallTargetKey({ id: 'gw_1', installId: 'inst_abc', url: 'http://127.0.0.1:9119' }),
    'install:inst_abc',
  );
  assert.equal(
    buildRelayInstallTargetKey({ id: 'gw_1', url: 'http://192.168.1.20:9119/' }),
    'url:http://192.168.1.20:9119',
  );
  assert.equal(
    buildRelayInstallTargetKey({ id: 'relay_inst_9', url: 'https://inst_9.relay.hermes.internal' }),
    'gw:relay_inst_9',
  );
});

test('isPublicCleartextGatewayUrl allows loopback/LAN/Tailscale/HTTPS and rejects public HTTP', () => {
  assert.equal(isPublicCleartextGatewayUrl('http://127.0.0.1:9119'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://localhost:9119'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://192.168.1.10:9119'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://10.0.0.5:9119'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://172.16.4.2:9119'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://100.80.1.2:9119'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://mybox.local:9119'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://node.tailnet.ts.net'), false);
  assert.equal(isPublicCleartextGatewayUrl('https://gw.example.com'), false);
  assert.equal(isPublicCleartextGatewayUrl('https://inst-1.relay.hermes.internal'), false);
  assert.equal(isPublicCleartextGatewayUrl('not-a-url'), false);
  assert.equal(isPublicCleartextGatewayUrl('http://gw.example.com:9119'), true);
  assert.equal(isPublicCleartextGatewayUrl('http://8.8.8.8:9119'), true);
});

test('isDirectRelayInstallEligible handles every eligibility and mode branch', () => {
  assert.deepEqual(
    isDirectRelayInstallEligible({ status: 'connected', hasRelay: true, url: 'http://127.0.0.1:9119' }),
    { eligible: false, mode: 'install_and_bind', reason: 'already_relay' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      hasRelay: true,
      url: 'http://127.0.0.1:9119',
      pluginUpdate: createCheckingPluginUpdateState('gw_1'),
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'already_relay' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      hasRelay: true,
      url: 'http://127.0.0.1:9119',
      pluginUpdate: createCheckFailedPluginUpdateState('gw_1', 0, 'timeout'),
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'already_relay' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      hasRelay: true,
      url: 'http://127.0.0.1:9119',
      pluginUpdate: { ...createNotInstalledPluginUpdateState('gw_1'), installed: true },
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'already_relay' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      activeRouteKind: 'lan',
      hasRelay: true,
      url: 'http://192.168.1.20:9119',
      pluginUpdate: { ...createNotInstalledPluginUpdateState('gw_1'), nativeManageSupported: true },
    }),
    { eligible: true, mode: 'install_and_bind' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'offline',
      hasRelay: true,
      url: 'http://192.168.1.20:9119',
      pluginUpdate: createNotInstalledPluginUpdateState('gw_1'),
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'offline' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      activeRouteKind: 'relay',
      hasRelay: true,
      url: 'http://192.168.1.20:9119',
      pluginUpdate: createNotInstalledPluginUpdateState('gw_1'),
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'offline' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({ status: 'offline', hasRelay: false, url: 'http://127.0.0.1:9119' }),
    { eligible: false, mode: 'install_and_bind', reason: 'offline' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      activeRouteKind: 'relay',
      hasRelay: false,
      url: 'http://127.0.0.1:9119',
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'offline' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      hasRelay: false,
      url: 'http://127.0.0.1:9119',
      pluginUpdate: { installed: false, nativeManageSupported: false },
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'legacy_gateway' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      hasRelay: false,
      url: 'http://public.example.com:9119',
    }),
    { eligible: false, mode: 'install_and_bind', reason: 'cleartext_public' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      activeRouteKind: 'lan',
      hasRelay: false,
      url: 'http://192.168.1.20:9119',
      pluginUpdate: { installed: false, nativeManageSupported: true },
    }),
    { eligible: true, mode: 'install_and_bind' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      activeRouteKind: 'lan',
      hasRelay: false,
      url: 'http://192.168.1.20:9119',
      pluginUpdate: { installed: true, pluginStatus: 'enabled' },
    }),
    { eligible: true, mode: 'bind_only' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      activeRouteKind: 'lan',
      hasRelay: false,
      url: 'http://192.168.1.20:9119',
      pluginUpdate: { installed: true, pluginStatus: 'disabled' },
    }),
    { eligible: true, mode: 'install_and_bind' },
  );
  assert.deepEqual(
    isDirectRelayInstallEligible({
      status: 'connected',
      activeRouteKind: 'lan',
      hasRelay: false,
      url: 'http://192.168.1.20:9119',
      pluginUpdate: { installed: true, pluginStatus: 'not enabled', updateAvailable: false },
    }),
    { eligible: true, mode: 'install_and_bind' },
  );
});

test('isPluginStatusDisabled recognizes Hermes v0.23.2 not enabled and disabled variants without flagging active states', () => {
  assert.equal(isPluginStatusDisabled('not enabled'), true);
  assert.equal(isPluginStatusDisabled('not_enabled'), true);
  assert.equal(isPluginStatusDisabled('not-enabled'), true);
  assert.equal(isPluginStatusDisabled('Not Enabled (user)'), true);
  assert.equal(isPluginStatusDisabled('disabled'), true);
  assert.equal(isPluginStatusDisabled('inactive'), true);
  assert.equal(isPluginStatusDisabled('off'), true);
  assert.equal(isPluginStatusDisabled('unloaded'), true);
  assert.equal(isPluginStatusDisabled('installed'), true);
  assert.equal(isPluginStatusDisabled('available'), true);
  assert.equal(isPluginStatusDisabled('enabled'), false);
  assert.equal(isPluginStatusDisabled('active'), false);
  assert.equal(isPluginStatusDisabled('loaded'), false);
  assert.equal(isPluginStatusDisabled('running'), false);
  assert.equal(isPluginStatusDisabled(null), false);
  assert.equal(isPluginStatusDisabled(''), false);
});

test('classifyRelayEnrollError classifies HTTP 409, passwordless remote, legacy, 401, 404, and generic', () => {
  assert.equal(classifyRelayEnrollError(new Error('HTTP 409: ALREADY_ENROLLED')).kind, 'conflict_409');
  assert.equal(classifyRelayEnrollError({ detail: 'PASSWORDLESS_REMOTE_FORBIDDEN' }).kind, 'passwordless_remote');
  assert.equal(classifyRelayEnrollError({ code: -32601, message: 'Method not found' }).kind, 'legacy_gateway');
  assert.equal(classifyRelayEnrollError(new Error('HTTP 401: Unauthorized')).kind, 'auth_401');
  assert.equal(classifyRelayEnrollError(new Error('HTTP 404: Not Found')).kind, 'not_found_404');
  assert.equal(classifyRelayEnrollError(new Error('Boom')).kind, 'generic');
  assert.equal(classifyRelayEnrollError(null).kind, 'generic');
});

test('createPreAuthKey forwards expectedInstallId when provided and omits when blank', async () => {
  const bodies = [];
  const client = createRelayAccountClient({
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body || '{}')));
      return new Response(
        JSON.stringify({ ok: true, preAuthKey: 'hf_pre_test', expiresAtMs: 123, ttlSec: 60 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  await client.createPreAuthKey({
    controlPlaneUrl: 'http://127.0.0.1:18787',
    sessionToken: 'sess_1',
    ttlSec: 60,
    expectedInstallId: 'install_box_1',
  });
  await client.createPreAuthKey({
    controlPlaneUrl: 'http://127.0.0.1:18787',
    sessionToken: 'sess_1',
    ttlSec: 60,
    expectedInstallId: '   ',
  });
  assert.deepEqual(bodies[0], { ttlSec: 60, expectedInstallId: 'install_box_1' });
  assert.deepEqual(bodies[1], { ttlSec: 60 });
});

test('evaluateGatewayRelayAccess locks relay and enables direct install when hasRelay is stale and plugin is confirmed missing', () => {
  const decision = evaluateGatewayRelayAccess({
    cloudSignedIn: true,
    hasRelay: true,
    status: 'connected',
    activeRouteKind: 'lan',
    url: 'http://192.168.1.20:9119',
    pluginUpdate: { ...createNotInstalledPluginUpdateState('gw_1'), nativeManageSupported: true },
  });
  assert.equal(decision.canSelectRelay, false);
  assert.equal(decision.needsPluginInstallOrBind, true);
  assert.equal(decision.canDirectInstall, true);
  assert.equal(decision.unavailableReason, 'no_plugin');
  assert.deepEqual(decision.directInstallEligibility, { eligible: true, mode: 'install_and_bind' });
});
