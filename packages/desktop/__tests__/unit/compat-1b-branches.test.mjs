/**
 * Subtask 1B Desktop Branch Coverage Supplement:
 * Covers remaining success/fallback branches of automationRest.toggleSkill, searchSkillsHub,
 * and settingsExtensionsActions RPC error handling.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayCapabilityStore } from '@hermes-flux/core';
import { createAutomationRestClient } from '../../dist/renderer/automationRest.mjs';
import { createSettingsExtensionsActions } from '../../dist/renderer/services/settingsExtensionsActions.mjs';
import {
  buildGatewayAuthAttemptResult,
  createProductionHandshakeInspector,
  createProductionWsTicketRefresher,
} from '../../dist/renderer/gateway/multiGatewayAuthHelper.mjs';
import {
  createFencedProjectDirectoryWiring,
  fetchVerifiedProfileStatus,
} from '../../dist/renderer/services/gatewayProfileStatusHelper.mjs';
import { createProjectDirectoryActions } from '../../dist/renderer/services/projectDirectoryActions.mjs';

test('automationRest: toggleSkill & searchSkillsHub success paths and non-409/400 error passthrough', async () => {
  const seen = [];
  const client = createAutomationRestClient({
    baseUrl: 'https://gw.example',
    proxy: async (opts) => {
      seen.push(opts);
      if (opts.path === '/api/skills/toggle') {
        if (opts.body.name === 'fail-500') throw new Error('HTTP 500: boom');
        return { ok: true, name: opts.body.name, enabled: opts.body.enabled };
      }
      if (opts.path === '/api/skills/hub/search') {
        if (opts.params?.q === 'boom') throw new Error('HTTP 502: bad gateway');
        return { results: [] };
      }
      return {};
    },
  });

  const okToggle = await client.toggleSkill({
    name: 's1',
    enabled: false,
    profile: 'work',
    path: '/skills/s1',
  });
  assert.equal(okToggle.ok, true);
  assert.deepEqual(seen[0].params, { profile: 'work' });
  assert.equal(seen[0].body.path, '/skills/s1');

  await client.toggleSkill({ name: 's2', enabled: true });
  assert.equal(seen[1].params, undefined);

  await assert.rejects(
    () => client.toggleSkill({ name: 'fail-500', enabled: true }),
    (err) => err.status === 500 && err.skillsError?.kind === 'other',
  );

  const okSearch = await client.searchSkillsHub({
    query: 'git',
    source: 'all',
    limit: 10,
    profile: 'work',
  });
  assert.deepEqual(okSearch, { results: [] });
  assert.deepEqual(seen[3].params, { q: 'git', source: 'all', limit: '10', profile: 'work' });

  await client.searchSkillsHub({ query: 'minimal' });
  assert.deepEqual(seen[4].params, { q: 'minimal' });

  await assert.rejects(
    () => client.searchSkillsHub({ query: 'boom' }),
    (err) => err.status === 502 && err.skillsError?.kind === 'other',
  );
});

test('settingsExtensionsActions: generic RPC errors pass through describeRpcError without skillsError', async () => {
  const actions = createSettingsExtensionsActions({
    getGatewayClient: () => ({
      request: async () => {
        throw new Error('ECONNRESET');
      },
    }),
    isConnected: () => true,
    getFallbackProfile: () => 'default',
    getActiveBotDetail: () => undefined,
    getSettingsSkills: () => ({ status: 'idle' }),
    getMcpStatus: () => 'idle',
    getSkillsStatus: () => 'idle',
    getSection: () => 'extensions',
    refreshActiveCapabilities: async () => {},
    loadExtensions: async () => {},
    t: (key) => key,
    describeRpcError: (err) => `described:${err instanceof Error ? err.message : String(err)}`,
    bootLog: { warn: () => {} },
  });

  const s = await actions.onSearchSkillsHub('default', 'q', 1);
  assert.equal(s.ok, false);
  assert.equal(s.message, 'described:ECONNRESET');
  assert.equal(s.skillsError, undefined);

  const i = await actions.onInstallSkill('default', 'demo');
  assert.equal(i.ok, false);
  assert.equal(i.message, 'described:ECONNRESET');
  assert.equal(i.skillsError, undefined);
});

test('multiGatewayAuthHelper: covers buildGatewayAuthAttemptResult, handshake inspector & ticket refresher branches', async () => {
  // Explicit null rawVersion preserved; fallback from probeRes when fullRes omits rawVersion
  const withExplicitNull = buildGatewayAuthAttemptResult({
    fullRes: { ok: true, rawVersion: null, version: undefined, latency: 12 },
    probeRes: { ok: true, rawVersion: '1.1.2', version: '1.1.2' },
    routeKind: 'direct',
    targetUrl: 'https://gw.example',
    authError: false,
  });
  assert.equal(withExplicitNull.rawVersion, null);

  const fromProbeRaw = buildGatewayAuthAttemptResult({
    fullRes: { ok: true, latency: undefined },
    probeRes: { ok: true, rawVersion: '1.0.7', version: '1.0.7', authRequired: true },
    routeKind: 'direct',
    targetUrl: 'https://gw.example',
    fallbackLatency: 45,
    authError: false,
  });
  assert.equal(fromProbeRaw.rawVersion, '1.0.7');
  assert.equal(fromProbeRaw.latency, 45);
  assert.equal(fromProbeRaw.authRequired, true);

  const emptyBoth = buildGatewayAuthAttemptResult({
    fullRes: { ok: false, message: 'err' },
    routeKind: 'relay',
    targetUrl: 'https://inst.relay.hermes.internal',
    authError: true,
  });
  assert.equal(emptyBoth.rawVersion, null);

  const cfg = { id: 'gw-1', name: 'G', url: 'http://127.0.0.1:9119' };

  // Inspector: empty baseUrl -> null
  const noUrlInspector = createProductionHandshakeInspector({
    getDesktopApi: () => ({}),
    resolveEffectiveBaseUrl: () => '',
  });
  assert.equal(await noUrlInspector(cfg), null);

  // Inspector: httpProxy returns string JSON, non-credible object, 403 Origin rejection, and plain error
  const jsonStringInspector = createProductionHandshakeInspector({
    getDesktopApi: () => ({
      httpProxy: async () => JSON.stringify({ auth_required: false, private_launch: true, version: '1.1.2' }),
    }),
    resolveEffectiveBaseUrl: () => 'http://127.0.0.1:9119',
  });
  const sProbe = await jsonStringInspector(cfg);
  assert.equal(sProbe?.ok, true);
  assert.equal(sProbe?.authRequired, false);
  assert.equal(sProbe?.privateLaunch, true);

  const emptyObjInspector = createProductionHandshakeInspector({
    getDesktopApi: () => ({ httpProxy: async () => ({ foo: 'bar' }) }),
    resolveEffectiveBaseUrl: () => 'http://127.0.0.1:9119',
  });
  assert.equal(await emptyObjInspector(cfg), null);

  const originRejectInspector = createProductionHandshakeInspector({
    getDesktopApi: () => ({
      httpProxy: async () => {
        const err = new Error('Forbidden: invalid origin header');
        err.status = 403;
        throw err;
      },
    }),
    resolveEffectiveBaseUrl: () => 'http://127.0.0.1:9119',
  });
  const originProbe = await originRejectInspector(cfg);
  assert.equal(originProbe?.ok, false);
  assert.equal(originProbe?.originRejected, true);
  assert.equal(originProbe?.status, 403);

  // Inspector: authenticateGateway probeOnly fallback (ok, not-ok, throw) + no bridge
  const probeFallbackOk = createProductionHandshakeInspector({
    getDesktopApi: () => ({
      authenticateGateway: async () => ({ ok: true, authRequired: true, statusExtras: { privateLaunch: false } }),
    }),
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal((await probeFallbackOk(cfg))?.authRequired, true);

  const probeFallbackErr = createProductionHandshakeInspector({
    getDesktopApi: () => ({
      authenticateGateway: async () => ({ ok: false, message: 'Origin mismatch' }),
    }),
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal((await probeFallbackErr(cfg))?.errorMessage, 'Origin mismatch');

  const probeFallbackThrow = createProductionHandshakeInspector({
    getDesktopApi: () => ({
      authenticateGateway: async () => {
        throw new Error('offline');
      },
    }),
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal(await probeFallbackThrow(cfg), null);

  const noBridgeInspector = createProductionHandshakeInspector({
    getDesktopApi: () => undefined,
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal(await noBridgeInspector(cfg), null);

  // Ticket refresher: unavailable, string JSON ok, missing ticket, HTTP 403 error, plain string error
  const noBridgeRefresher = createProductionWsTicketRefresher({
    getDesktopApi: () => undefined,
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal((await noBridgeRefresher(cfg)).status, 401);

  const okStringRefresher = createProductionWsTicketRefresher({
    getDesktopApi: () => ({ httpProxy: async () => JSON.stringify({ ticket: 'tk-str' }) }),
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal((await okStringRefresher(cfg)).ticket, 'tk-str');

  const missingTicketRefresher = createProductionWsTicketRefresher({
    getDesktopApi: () => ({ httpProxy: async () => ({}) }),
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal((await missingTicketRefresher(cfg)).ok, false);

  const err403Refresher = createProductionWsTicketRefresher({
    getDesktopApi: () => ({
      httpProxy: async () => {
        throw new Error('HTTP 403 Forbidden');
      },
    }),
    resolveEffectiveBaseUrl: () => 'https://gw.example',
  });
  assert.equal((await err403Refresher(cfg)).status, 403);
});

test('gatewayProfileStatusHelper & projectDirectoryActions: covers all error, fallback, fence, and recovery branches', async () => {
  const store = createGatewayCapabilityStore();
  const baseSlot = {
    gatewayId: 'gw-1',
    config: { id: 'gw-1', name: 'G', url: 'https://gw.example' },
    capabilityStore: store,
  };

  // No capabilityStore
  assert.equal(
    (await fetchVerifiedProfileStatus({ ...baseSlot, capabilityStore: undefined }, 'work', { getEffectiveUrl: (u) => u })).ok,
    false,
  );
  // No restProxy and no httpProxy
  assert.equal(
    (await fetchVerifiedProfileStatus(baseSlot, 'work', { getEffectiveUrl: (u) => u })).ok,
    false,
  );
  // httpProxy throws
  assert.equal(
    (
      await fetchVerifiedProfileStatus(baseSlot, 'work', {
        getDesktopApi: () => ({ httpProxy: async () => { throw new Error('net'); } }),
        getEffectiveUrl: (u) => u,
      })
    ).ok,
    false,
  );
  // Invalid JSON string & non-credible payload
  assert.equal(
    (
      await fetchVerifiedProfileStatus(baseSlot, 'work', {
        getDesktopApi: () => ({ httpProxy: async () => '{bad-json' }),
        getEffectiveUrl: (u) => u,
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await fetchVerifiedProfileStatus(baseSlot, 'work', {
        getDesktopApi: () => ({ httpProxy: async () => ({}) }),
        getEffectiveUrl: (u) => u,
      })
    ).ok,
    false,
  );
  // Stale fence dropped during in-flight fetch
  const staleRes = await fetchVerifiedProfileStatus(
    {
      ...baseSlot,
      restProxy: async () => {
        store.recordGatewayRestartCompleted('gw-1');
        return { version: '1.1.2', fs_rename: true };
      },
    },
    'work',
    { getEffectiveUrl: (u) => u },
  );
  assert.equal(staleRes.ok, false);

  // createFencedProjectDirectoryWiring: refresh missing slot, reauth missing gwId, reauth ok & throw, ensure already supported
  let rendered = 0;
  const slotWithRest = {
    ...baseSlot,
    restProxy: async () => ({ version: '1.1.2', fs_rename: true, config_unset: ['model'] }),
  };
  const wiring = createFencedProjectDirectoryWiring({
    getState: () => ({ gatewayUrl: 'https://gw.example', gatewayConnected: true, profileName: 'default' }),
    resolveSelectedGatewayId: () => 'gw-1',
    resolveTargetProfile: () => 'work',
    getGatewaySlot: (id) => (id === 'gw-1' ? slotWithRest : undefined),
    getGatewayClient: () => null,
    getGatewayUrl: () => 'https://gw.example',
    isGatewayConnected: () => true,
    getDesktopApi: () => ({ httpProxy: async () => ({ path: '/srv', entries: [] }) }),
    getEffectiveUrl: (u) => u,
    connectGatewayInstance: async () => true,
    renderSettingsSurface: () => { rendered += 1; },
  });
  assert.equal((await wiring.onRefreshProjectDirectoryCapability({ gatewayId: 'missing' })).ok, false);
  assert.equal((await wiring.onRefreshProjectDirectoryCapability()).ok, true);
  assert.ok(rendered >= 1);
  assert.equal((await wiring.onReauthenticateProjectDirectoryGateway()).ok, true);
  assert.equal((await wiring.onBrowseProjectDirectory('/srv')).ok, true);

  const wiringErr = createFencedProjectDirectoryWiring({
    getState: () => ({ gatewayUrl: 'https://gw.example', gatewayConnected: true, profileName: 'default' }),
    resolveSelectedGatewayId: () => '',
    resolveTargetProfile: () => 'default',
    getGatewayClient: () => null,
    getGatewayUrl: () => 'https://gw.example',
    isGatewayConnected: () => true,
    getEffectiveUrl: (u) => u,
    connectGatewayInstance: async () => { throw new Error('reauth boom'); },
  });
  assert.equal((await wiringErr.onReauthenticateProjectDirectoryGateway()).ok, false);
  assert.equal((await wiringErr.onReauthenticateProjectDirectoryGateway({ gatewayId: 'gw-x' })).ok, false);

  // projectDirectoryActions direct slot fallback (without ensureProfileFsRenameCapability) + fallback callback
  let callbackCalled = false;
  const actionsDirect = createProjectDirectoryActions({
    getState: () => ({ gatewayUrl: 'https://gw.example', gatewayConnected: true, profileName: 'default' }),
    getSelectedGatewayId: () => 'gw-1',
    getGatewaySlot: () => baseSlot,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      httpProxy: async (req) => {
        if (req.path === '/api/fs/rename') throw new Error('HTTP 501 {"code":"atomic_rename_unsupported"}');
        return { path: '/srv', entries: [] };
      },
    }),
    getEffectiveUrl: (u) => u,
    onFsRenameCapabilityUpdate: () => { callbackCalled = true; },
  });
  store.applyStatusSnapshot('gw-1', { verified: true, rawVersion: '1.1.2', fsRename: true, profile: 'default' });
  await actionsDirect.onBrowseProjectDirectory('/srv');
  const ren = await actionsDirect.onRenameProjectDirectory('/srv/a', 'b');
  assert.equal(ren.ok, false);
  assert.equal(store.getProfileCapabilities('gw-1', 'default').fsRename, 'denied');
  assert.equal(callbackCalled, false);

  // Additional Round 5 branch coverage: pending/unknown mismatch, local-only renameDirectory, string negotiator, and sanitized empty fallback
  store.applyStatusSnapshot('gw-1', { verified: true, rawVersion: '1.1.2', fsRename: true, profile: 'p-pend' });
  const pendingSlot = { ...baseSlot, capabilityStore: store };
  const pendingActions = createProjectDirectoryActions({
    getState: () => ({ gatewayUrl: 'https://gw.example', gatewayConnected: true, profileName: 'p-pend' }),
    getSelectedGatewayId: () => 'gw-1',
    getGatewaySlot: () => pendingSlot,
    getGatewayClient: () => null,
    getEffectiveUrl: (u) => u,
    ensureProfileFsRenameCapability: async () => {
      store.applyStatusSnapshot('gw-1', { verified: true, rawVersion: '1.1.2', fsRenamePending: true, profile: 'p-pend' });
      return 'supported';
    },
  });
  const pendRes = await pendingActions.onRenameProjectDirectory('/srv/a', 'b');
  assert.equal(pendRes.ok, false);
  assert.equal(pendRes.code, 'FS_RENAME_PENDING');

  // Local-only desktopApi (no httpProxy, no restProxy) renameDirectory wrapper & fence abort
  let selectedGw = 'gw-local';
  let localRenCalls = 0;
  const localActions = createProjectDirectoryActions({
    getState: () => ({ gatewayUrl: 'http://127.0.0.1:9119', gatewayConnected: true, profileName: 'default' }),
    getSelectedGatewayId: () => selectedGw,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      renameDirectory: async (p, n) => {
        localRenCalls += 1;
        return { ok: true, path: `${p}-${n}` };
      },
    }),
    getEffectiveUrl: (u) => u,
  });
  const okLocalRen = await localActions.onRenameProjectDirectory('/tmp/a', 'b', { source: 'local_fs' });
  assert.equal(okLocalRen.ok, true);
  assert.equal(localRenCalls, 1);

  // ensureProfileFsRenameCapability returning non-ok (missing store & failed fetch)
  const noStoreWiring = createFencedProjectDirectoryWiring({
    getState: () => ({ gatewayUrl: 'https://gw.example', gatewayConnected: true, profileName: 'default' }),
    resolveSelectedGatewayId: () => 'gw-ns',
    resolveTargetProfile: () => 'default',
    getGatewaySlot: () => ({ gatewayId: 'gw-ns', config: { id: 'gw-ns', name: 'NS', url: 'https://gw.example' }, connected: true }),
    getGatewayClient: () => null,
    getGatewayUrl: () => 'https://gw.example',
    isGatewayConnected: () => true,
    getEffectiveUrl: (u) => u,
  });
  const noStoreRen = await noStoreWiring.onRenameProjectDirectory('/srv/a', 'b');
  assert.equal(noStoreRen.ok, false);

  const failFetchWiring = createFencedProjectDirectoryWiring({
    getState: () => ({ gatewayUrl: 'https://gw.example', gatewayConnected: true, profileName: 'default' }),
    resolveSelectedGatewayId: () => 'gw-ff',
    resolveTargetProfile: () => 'default',
    getGatewaySlot: () => ({
      gatewayId: 'gw-ff',
      config: { id: 'gw-ff', name: 'FF', url: 'https://gw.example' },
      connected: true,
      capabilityStore: createGatewayCapabilityStore(),
      restProxy: async () => { throw new Error('HTTP 500'); },
    }),
    getGatewayClient: () => null,
    getGatewayUrl: () => 'https://gw.example',
    isGatewayConnected: () => true,
    getEffectiveUrl: (u) => u,
  });
  const failFetchRen = await failFetchWiring.onRenameProjectDirectory('/srv/a', 'b');
  assert.equal(failFetchRen.ok, false);
});
