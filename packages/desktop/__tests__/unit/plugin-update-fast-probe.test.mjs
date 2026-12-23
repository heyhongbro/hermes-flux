import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayPluginUpdateService } from '../../dist/renderer/services/gatewayPluginUpdateService.mjs';
import { evaluateGatewayRelayAccess, isPluginConfirmedNotInstalled } from '@hermes-flux/core';
import { createSettingsDataService } from '../../dist/renderer/services/settingsDataService.mjs';
import {
  bindRendererBeforeUnloadGuard,
  hasActivePluginOrRelayOperation,
} from '../../dist/renderer/services/pluginUpdateSummaryHelper.mjs';

function createBaseService(overrides = {}) {
  const rpcCalls = [];
  const restCalls = [];
  let manifestVersion = '0.1.13';
  const service = createGatewayPluginUpdateService({
    getGateways: () => [{ id: 'gw_1', name: 'GW 1', enabled: true, hasRelay: true, status: 'connected' }],
    getClient: () => ({
      async request(method, params, timeoutMs) {
        rpcCalls.push({ method, params, timeoutMs });
        if (overrides.onRpc) return overrides.onRpc(method, params, timeoutMs);
        return {};
      },
    }),
    restProxy: async (gwId, req) => {
      restCalls.push({ gwId, req });
      if (overrides.onRest) return overrides.onRest(gwId, req);
      return null;
    },
    waitForGatewayReady: async () => true,
    fetchLatestManifest: async () => (overrides.manifest === undefined ? { version: manifestVersion, tag: `v${manifestVersion}` } : overrides.manifest),
    onStateChange: overrides.onStateChange ?? (() => {}),
    t: (k) => k,
    now: overrides.now ?? (() => 10_000),
    pollIntervalMs: 0,
    restartPollBudgetMs: 1_000,
    ...overrides.deps,
  });
  return {
    service,
    rpcCalls,
    restCalls,
    setManifestVersion: (v) => {
      manifestVersion = v;
    },
  };
}

test('fast list succeeds -> zero /status REST calls (avoids spurious 404/502)', async () => {
  const ctx = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
      }
      return {};
    },
  });
  try {
    const res = await ctx.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.phase, 'up_to_date');
    assert.equal(ctx.restCalls.length, 0);
    assert.deepEqual(
      ctx.rpcCalls.map((c) => [c.method, c.params?.action]),
      [['plugins.manage', 'list']],
    );
  } finally {
    ctx.service.dispose();
  }
});

test('timeout fallback: plugins.manage list timeout falls back to /status first and resolves available/up_to_date', async () => {
  const ctxAvail = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' with id 3 timed out after 12000ms");
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { installed: true, enrolled: true, pluginVersion: '0.1.12' };
      }
      return {};
    },
  });
  try {
    const res = await ctxAvail.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.latestVersion, '0.1.13');
    assert.equal(res?.updateAvailable, true);
    assert.equal(res?.autoUpdateSupported, true);
    assert.equal(res?.phase, 'available');
    assert.equal(ctxAvail.restCalls.length, 1);
    assert.equal(ctxAvail.restCalls[0].req.method, 'GET');
    assert.equal(ctxAvail.restCalls[0].req.path, '/api/plugins/hermes-flux-relay/status');
    assert.equal(ctxAvail.restCalls[0].req.noRetry, true);
    assert.deepEqual(
      ctxAvail.rpcCalls.map((c) => [c.method, c.params?.action]),
      [['plugins.manage', 'list']],
    );
  } finally {
    ctxAvail.service.dispose();
  }

  const ctxUpToDate = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      return {};
    },
    onRest: async () => ({ installed: true, pluginVersion: '0.1.12' }),
  });
  try {
    const res = await ctxUpToDate.service.checkGateway('gw_1');
    assert.equal(res?.installed, true);
    assert.equal(res?.phase, 'up_to_date');
    assert.deepEqual(
      ctxUpToDate.rpcCalls.map((c) => [c.method, c.params?.action]),
      [['plugins.manage', 'list']],
    );
  } finally {
    ctxUpToDate.service.dispose();
  }
});

test('timeout fallback: list timeout + /status 404 or invalid payloads fall back to plugins.list and normalize "?"', async () => {
  const badRestCases = [
    async () => {
      throw new Error('HTTP 404 Not Found');
    },
    async () => ({ installed: false, pluginVersion: '0.1.12' }),
    async () => ({ installed: true, pluginVersion: '   ' }),
    async () => 'not-an-object',
  ];
  for (const onRest of badRestCases) {
    const ctx = createBaseService({
      manifest: { version: '0.1.12', tag: 'v0.1.12' },
      onRest,
      onRpc: async (method, params) => {
        if (method === 'plugins.manage' && params?.action === 'list') {
          throw new Error("RPC request 'plugins.manage' with id 7 timed out after 12000ms");
        }
        if (method === 'plugins.list') {
          return { plugins: [{ name: 'hermes-flux-relay', version: '?', enabled: true }] };
        }
        if (method === 'plugins.manage' && params?.action === 'check') {
          throw new Error('check unreachable');
        }
        return {};
      },
    });
    try {
      const res = await ctx.service.checkGateway('gw_1', { force: true });
      assert.equal(res?.installed, true);
      assert.equal(res?.currentVersion, null);
      assert.equal(res?.nativeManageSupported, true);
      assert.equal(res?.phase, 'up_to_date');
      assert.deepEqual(
        ctx.rpcCalls.map((c) => [c.method, c.params?.action ?? null]),
        [
          ['plugins.manage', 'list'],
          ['plugins.list', null],
          ['plugins.manage', 'check'],
        ],
      );
    } finally {
      ctx.service.dispose();
    }
  }

  // Empty plugins.list -> confirmed not installed (not failed)
  const ctxEmpty = createBaseService({
    onRest: async () => null,
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.list') return { plugins: [] };
      return {};
    },
  });
  try {
    const res = await ctxEmpty.service.checkGateway('gw_1');
    assert.equal(res?.installed, false);
    assert.equal(res?.phase, 'up_to_date');
    assert.equal(res?.nativeManageSupported, true);
  } finally {
    ctxEmpty.service.dispose();
  }

  // plugins.list also throws -> failed with error message
  const ctxErr = createBaseService({
    onRest: async () => null,
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.list') throw new Error('plugins.list crashed');
      return {};
    },
  });
  try {
    const res = await ctxErr.service.checkGateway('gw_1');
    assert.equal(res?.installed, false);
    assert.equal(res?.phase, 'failed');
    assert.equal(res?.errorMessage, 'plugins.list crashed');
  } finally {
    ctxErr.service.dispose();
  }
});

test('timeout fallback: /status hanging past 4s falls back cleanly to plugins.list via virtual timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = createBaseService({
    manifest: { version: '0.1.12', tag: 'v0.1.12' },
    onRest: () => new Promise(() => {}),
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', enabled: true }] };
      }
      return {};
    },
  });
  try {
    const pending = ctx.service.checkGateway('gw_1');
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.equal(ctx.rpcCalls.length, 1);
    assert.equal(ctx.restCalls.length, 1);
    t.mock.timers.tick(4_000);
    const res = await pending;
    assert.equal(res?.installed, true);
    assert.equal(res?.currentVersion, '0.1.12');
    assert.equal(res?.phase, 'up_to_date');
    assert.deepEqual(
      ctx.rpcCalls.map((c) => [c.method, c.params?.action ?? null]),
      [
        ['plugins.manage', 'list'],
        ['plugins.list', null],
        ['plugins.manage', 'check'],
      ],
    );
  } finally {
    ctx.service.dispose();
    t.mock.timers.reset();
  }
});

test('self_cloned provenance: git row with installed_sha still calls plugins.manage check', async () => {
  const ctx = createBaseService({
    manifest: { version: '0.1.10', tag: 'v0.1.10' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return {
          plugins: [{
            name: 'hermes-flux-relay',
            version: '0.1.9',
            source: 'git',
            installed_sha: '1111111111111111111111111111111111111111',
          }],
        };
      }
      if (method === 'plugins.manage' && params?.action === 'check') {
        return {
          check_results: [{
            name: 'hermes-flux-relay',
            class: 'self_cloned',
            current: '1111111111111111111111111111111111111111',
            latest: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
            update_available: true,
            reason: 'Editable install linked to /opt/dev/hermes-flux-relay-plugin',
          }],
        };
      }
      return {};
    },
  });
  try {
    const res = await ctx.service.checkGateway('gw_1');
    assert.equal(res?.provenanceClass, 'self_cloned');
    assert.equal(res?.phase, 'manual_required');
    assert.equal(res?.reason, 'Editable install linked to /opt/dev/hermes-flux-relay-plugin');
    assert.equal(ctx.restCalls.length, 0);
    assert.deepEqual(
      ctx.rpcCalls.map((c) => [c.method, c.params?.action]),
      [
        ['plugins.manage', 'list'],
        ['plugins.manage', 'check'],
      ],
    );
  } finally {
    ctx.service.dispose();
  }
});

test('finalizeUpdatedState falls back to /status when post-update plugins.manage list times out', async () => {
  let updated = false;
  const ctx = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        if (!updated) {
          return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
        }
        throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
      }
      if (method === 'plugins.manage' && params?.action === 'update') {
        updated = true;
        return { ok: true, restart_required: false };
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { installed: true, pluginVersion: '0.1.13' };
      }
      return {};
    },
  });
  try {
    await ctx.service.checkGateway('gw_1');
    assert.equal(ctx.restCalls.length, 0);
    const res = await ctx.service.startUpdate('gw_1');
    assert.equal(res?.phase, 'updated');
    assert.equal(res?.currentVersion, '0.1.13');
    assert.equal(
      ctx.restCalls.filter((c) => c.req.path === '/api/plugins/hermes-flux-relay/status').length,
      1,
    );
  } finally {
    ctx.service.dispose();
  }
});

function createMinimalSettingsDeps(pluginUpdateService) {
  const state = {
    isSettingsOpen: true,
    settingsSection: 'gateway',
    theme: 'dark-default',
    lang: 'zh',
    profiles: [],
    profileName: 'default',
    settingsScopedProfile: '',
    settingsProfiles: { status: 'idle' },
    settingsProviderViews: { status: 'idle' },
    settingsProviderFailures: [],
    settingsSubscriptionCatalog: { status: 'idle' },
    settingsCustomEndpoints: { status: 'idle' },
    settingsEndpointProfiles: {},
    settingsEndpointFailures: [],
    settingsProviderAdminBusy: false,
    settingsMcp: { status: 'idle' },
    settingsSkills: { status: 'idle' },
    settingsBusy: false,
    botManagementStatus: { status: 'uninitialized' },
    botManagementActiveBotId: '',
    botManagementDetail: null,
    botDrafts: {},
    botManagementError: null,
    botManagementConfirm: null,
    botManagementBusy: false,
    gatewayUrl: 'http://127.0.0.1:8080',
    username: '',
    password: '',
    gatewayConnected: true,
    gatewayConnecting: false,
    gatewayLatencyMs: 5,
    testStatus: null,
    appVersion: '1.0.0',
    platform: 'desktop',
    presenceLayout: 'dock',
    conversationWidth: 'wide',
    confirmModal: null,
  };
  return {
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => undefined,
    getCurrentTicket: () => null,
    getEffectiveUrl: (url) => url,
    render: () => {},
    t: (key) => key,
    describeRpcError: (err) => String(err),
    showToast: () => {},
    bootLog: { warn: () => {} },
    fetchModelOptions: async () => {},
    fetchProfiles: async () => {},
    testConnection: async () => ({ ok: true, latency: 10 }),
    connect: async () => {},
    disconnect: () => {},
    getFontPreferences: () => ({ fontFamily: 'sans-serif', fontSize: 14 }),
    setFontPreferences: () => {},
    applyFontPreferences: () => {},
    getActivityIndicatorVariant: () => 'pulse',
    setActivityIndicatorVariant: () => {},
    saveActivityIndicatorVariant: () => {},
    resolveActivityIndicatorVariant: (v) => v,
    resolveSkinId: (theme) => theme,
    writePresenceLayout: () => {},
    onPresenceLayoutChanged: () => {},
    profileAvatarCache: new Map(),
    persistAvatarCache: () => {},
    getGatewayConfigs: () => [{ id: 'gw_1', name: 'GW 1', url: 'http://127.0.0.1:8080', enabled: true, routeKind: 'relay' }],
    pluginUpdateService,
  };
}

test('ensureSettingsSectionData(gateway/cloud, true) preserves 30min plugin check TTL and avoids re-checking available state', async () => {
  let clock = 10_000;
  const observedPhases = [];
  let ctx;
  ctx = createBaseService({
    now: () => clock,
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onStateChange: () => {
      const st = ctx?.service?.getState('gw_1');
      if (st) observedPhases.push(st.phase);
    },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
      }
      return {};
    },
  });
  const settingsService = createSettingsDataService(createMinimalSettingsDeps(ctx.service));
  try {
    await ctx.service.checkAllConnected();
    assert.equal(ctx.service.getState('gw_1')?.phase, 'available');
    assert.equal(ctx.service.getState('gw_1')?.updateAvailable, true);
    assert.equal(ctx.rpcCalls.length, 1);

    observedPhases.length = 0;
    clock += 20_000; // past 15s foreground sync throttle, well inside 30min TTL
    settingsService.ensureSettingsSectionData('gateway', true);
    settingsService.ensureSettingsSectionData('cloud', true);
    await Promise.resolve();
    await Promise.resolve();

    assert.equal(ctx.rpcCalls.length, 1, 'foreground/section force refresh must not bypass 30min plugin check TTL');
    assert.equal(observedPhases.includes('checking'), false, 'must not reset available state back to checking');
    assert.equal(ctx.service.getState('gw_1')?.phase, 'available');

    // Explicit user check still forces re-check and transitions through checking
    const actions = settingsService.createSettingsActions();
    await actions.onCheckGatewayPluginUpdate?.('gw_1', { force: true });
    assert.equal(ctx.rpcCalls.length, 2);
    assert.equal(observedPhases[0], 'checking');
  } finally {
    ctx.service.dispose();
  }
});

test('passive TTL-expiry refresh does not flash checking and protects pending interactive phases', async () => {
  let clock = 10_000;
  let updateMode = 'consent';
  let restartFail = false;
  const observedPhases = [];
  let ctx;
  ctx = createBaseService({
    now: () => clock,
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onStateChange: () => {
      const st = ctx?.service?.getState('gw_1');
      if (st) observedPhases.push(st.phase);
    },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
      }
      if (method === 'plugins.manage' && params?.action === 'update') {
        if (updateMode === 'consent') return { consent_required: true, sha: 'abc1234', delta_lines: ['net'] };
        if (updateMode === 'scan_caution') return { scan_blocked: true, scan_verdict: 'caution', scan_findings: [] };
        if (updateMode === 'scan_blocked') return { scan_blocked: true, scan_verdict: 'dangerous', scan_findings: [] };
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (restartFail && req.path === '/api/gateway/restart') {
        throw new Error('401 Unauthorized');
      }
      return null;
    },
  });

  try {
    // 1. Seed available state
    const initial = await ctx.service.checkGateway('gw_1');
    assert.equal(initial?.phase, 'available');
    assert.equal(initial?.checkedAtMs, 10_000);
    assert.equal(ctx.rpcCalls.length, 1);

    // 2. Advance past 30min TTL and perform passive non-forced check: must refresh without flashing checking
    observedPhases.length = 0;
    clock += 31 * 60 * 1000;
    const refreshed = await ctx.service.checkGateway('gw_1');
    assert.equal(ctx.rpcCalls.length, 2);
    assert.equal(refreshed?.checkedAtMs, clock);
    assert.equal(refreshed?.phase, 'available');
    assert.equal(observedPhases.includes('checking'), false, 'passive TTL refresh must not flash checking on installed gateway');

    // 3. Verify pending interactive phases are protected from non-forced check even after TTL expiry
    const cases = [
      { mode: 'consent', expected: 'consent_required', trigger: () => ctx.service.startUpdate('gw_1') },
      { mode: 'scan_caution', expected: 'scan_caution', trigger: () => ctx.service.startUpdate('gw_1') },
      { mode: 'scan_blocked', expected: 'scan_blocked', trigger: () => ctx.service.startUpdate('gw_1') },
      { mode: 'restart_manual', expected: 'restart_manual_required', trigger: () => { restartFail = true; return ctx.service.restartGateway('gw_1'); } },
    ];
    for (const c of cases) {
      updateMode = c.mode;
      restartFail = false;
      const entered = await c.trigger();
      assert.equal(entered?.phase, c.expected);

      const callsBefore = ctx.rpcCalls.length;
      observedPhases.length = 0;
      clock += 31 * 60 * 1000;
      const preserved = await ctx.service.checkGateway('gw_1');
      assert.equal(preserved?.phase, c.expected, `non-forced check must preserve ${c.expected}`);
      assert.equal(ctx.rpcCalls.length, callsBefore, `non-forced check must not issue RPC while in ${c.expected}`);
      assert.equal(observedPhases.length, 0);
    }

    // 4. Explicit force check breaks out of pending interactive phase
    observedPhases.length = 0;
    const forced = await ctx.service.checkGateway('gw_1', { force: true });
    assert.equal(observedPhases[0], 'checking');
    assert.equal(forced?.phase, 'available');
  } finally {
    ctx.service.dispose();
  }
});

test('Relay POST /api/gateway/restart hitting 4012 GATEWAY_DEPARTED recovers via reconnect, while 401/4011 degrade cleanly', async () => {
  let postMode = 'departed';
  let statusPolls = 0;
  let readyCalls = 0;
  let version = '0.1.12';
  const observedPhases = [];
  let ctx;
  ctx = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onStateChange: () => {
      const st = ctx?.service?.getState('gw_1');
      if (st) observedPhases.push(st.phase);
    },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version, source: 'git', status: 'enabled' }] };
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/gateway/restart') {
        if (postMode === 'departed') throw new Error('Relay closed (4012): GATEWAY_DEPARTED');
        if (postMode === 'auth_timeout') throw new Error('HTTP 401: Session timeout');
        if (postMode === 'offline') throw new Error('Relay closed (4011): GATEWAY_OFFLINE');
      }
      if (req.path === '/api/actions/gateway-restart/status') {
        assert.equal(req.noRetry, true, 'Relay restart status poll must pass noRetry: true');
        statusPolls += 1;
        if (statusPolls === 1) throw new Error('Relay closed (4012): GATEWAY_DEPARTED');
        if (statusPolls === 2) return { ok: true, running: true };
        version = '0.1.13';
        return { ok: true, running: false, exit_code: 0 };
      }
      return null;
    },
    deps: {
      waitForGatewayReady: async () => {
        readyCalls += 1;
        return true;
      },
    },
  });

  try {
    await ctx.service.checkGateway('gw_1');
    observedPhases.length = 0;
    const recovered = await ctx.service.restartGateway('gw_1');
    assert.ok(observedPhases.includes('reconnecting'), 'must enter reconnecting after 4012 GATEWAY_DEPARTED');
    assert.ok(readyCalls >= 2, `must retry waitForGatewayReady after race disconnect (got ${readyCalls})`);
    assert.equal(recovered?.phase, 'updated');
    assert.equal(recovered?.currentVersion, '0.1.13');

    // Auth timeout & 4011 offline must NOT enter reconnecting
    for (const mode of ['auth_timeout', 'offline']) {
      postMode = mode;
      observedPhases.length = 0;
      const res = await ctx.service.restartGateway('gw_1');
      assert.equal(res?.phase, 'restart_manual_required', `${mode} must require manual restart`);
      assert.equal(observedPhases.includes('reconnecting'), false, `${mode} must not enter reconnecting`);
    }
  } finally {
    ctx.service.dispose();
  }
});

test('Relay pre-disconnect restart status timeout while running does not falsely mark updated', async () => {
  let clock = 10_000;
  const ctx = createBaseService({
    now: () => clock,
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', status: 'enabled' }] };
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/gateway/restart') return { ok: true };
      if (req.path === '/api/actions/gateway-restart/status') {
        clock += 600;
        return { ok: true, running: true };
      }
      return null;
    },
  });

  try {
    await ctx.service.checkGateway('gw_1');
    const res = await ctx.service.restartGateway('gw_1');
    assert.equal(res?.phase, 'restart_manual_required');
  } finally {
    ctx.service.dispose();
  }
});

test('Direct restart polling ignores stale flux_relay connected while action is running or exit_code is null', async () => {
  let version = '0.1.12';
  let statusPolls = 0;
  let apiStatusCallsDuringRestart = 0;
  const ctx = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    deps: {
      getGateways: () => [{ id: 'gw_1', name: 'Direct 1', enabled: true, hasRelay: false, routeKind: 'direct', status: 'connected' }],
    },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version, source: 'git', status: 'enabled' }] };
      }
      return {};
    },
    onRest: async (_gwId, req) => {
      if (req.path === '/api/gateway/restart') return { ok: true };
      if (req.path === '/api/actions/gateway-restart/status') {
        statusPolls += 1;
        if (statusPolls === 1) return { ok: true, running: true };
        if (statusPolls === 2) return { ok: true, running: false, exit_code: null };
        version = '0.1.13';
        return { ok: true, running: false, exit_code: 0 };
      }
      if (req.path === '/api/status') {
        if (statusPolls < 3) apiStatusCallsDuringRestart += 1;
        return { gateway_platforms: { flux_relay: { state: 'connected' } } };
      }
      return null;
    },
  });

  try {
    await ctx.service.checkGateway('gw_1');
    const res = await ctx.service.restartGateway('gw_1');
    assert.equal(apiStatusCallsDuringRestart, 0, 'must not poll /api/status while restart action is running or exit_code is null');
    assert.equal(statusPolls, 3);
    assert.equal(res?.phase, 'updated');
    assert.equal(res?.currentVersion, '0.1.13');
  } finally {
    ctx.service.dispose();
  }
});

test('finalizeUpdatedState blocks false updated toast when observed semver lags target, and ignores non-semver values', async () => {
  let version = '0.1.12';
  const toasts = [];
  const ctx = createBaseService({
    manifest: { version: '0.1.13', tag: 'v0.1.13' },
    deps: {
      showToast: (msg, _d, tone) => toasts.push({ msg, tone }),
    },
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        return { plugins: [{ name: 'hermes-flux-relay', version, source: 'git', status: 'enabled' }] };
      }
      if (method === 'plugins.manage' && params?.action === 'update') {
        return { ok: true, unchanged: false, restart_required: false };
      }
      return {};
    },
    onRest: async () => ({ gateway_platforms: { flux_relay: { state: 'connected' } } }),
  });

  try {
    await ctx.service.checkGateway('gw_1');
    // Still returns 0.1.12 after update -> must degrade to restart_manual_required with zero success toast
    const stale = await ctx.service.startUpdate('gw_1');
    assert.equal(stale?.phase, 'restart_manual_required');
    assert.equal(stale?.currentVersion, '0.1.12');
    assert.equal(stale?.updateAvailable, true);
    assert.equal(stale?.manualCommand, 'hermes gateway restart');
    assert.equal(toasts.length, 0);

    // Non-semver values ('?', 'dev') must NOT falsely trigger stale-version guard
    for (const [nonSemver, expectedVer] of [['?', '0.1.13'], ['dev', 'dev']]) {
      version = nonSemver;
      const res = await ctx.service.startUpdate('gw_1');
      assert.equal(res?.phase, 'updated', `non-semver "${nonSemver}" must not trigger stale guard`);
      assert.equal(res?.currentVersion, expectedVer, `unexpected currentVersion for "${nonSemver}"`);
    }
  } finally {
    ctx.service.dispose();
  }
});

test('hasActivePluginOrRelayOperation and bindRendererBeforeUnloadGuard protect active updates and installs', () => {
  const makeSvc = (entries) => ({ getStatesMap: () => new Map(entries) });

  assert.equal(hasActivePluginOrRelayOperation(undefined, undefined), false);
  for (const phase of ['up_to_date', 'checking', 'available', 'consent_required', 'failed']) {
    assert.equal(hasActivePluginOrRelayOperation(makeSvc([['gw', { phase }]]), makeSvc([])), false);
  }
  for (const phase of ['ready', 'done', 'failed', 'consent_required']) {
    assert.equal(hasActivePluginOrRelayOperation(makeSvc([]), makeSvc([['k', { phase }]])), false);
  }
  for (const phase of ['updating', 'restarting', 'reconnecting']) {
    assert.equal(hasActivePluginOrRelayOperation(makeSvc([['gw', { phase }]]), undefined), true);
  }
  for (const phase of ['installing', 'restarting', 'enrolling']) {
    assert.equal(hasActivePluginOrRelayOperation(undefined, makeSvc([['k', { phase }]])), true);
  }

  // beforeunload guard blocks unload without disposing while active, and disposes once on pagehide or idle unload
  const listeners = new Map();
  const win = {
    addEventListener: (type, fn) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };
  let active = true;
  let disposedCount = 0;
  bindRendererBeforeUnloadGuard(win, () => active, () => { disposedCount += 1; });

  let prevented = false;
  const ev = { preventDefault() { prevented = true; }, returnValue: undefined };
  listeners.get('beforeunload')[0](ev);
  assert.equal(prevented, true);
  assert.equal(ev.returnValue, '');
  assert.equal(disposedCount, 0);

  active = false;
  listeners.get('beforeunload')[0]({ preventDefault() {}, returnValue: undefined });
  assert.equal(disposedCount, 1);

  listeners.get('pagehide')[0]();
  assert.equal(disposedCount, 1, 'dispose must run at most once');
});

test('malformed plugins list payload fails probe instead of locking bound Cloud Relay', async () => {
  // 1. plugins.manage list returning {} (missing plugins array) -> failed, NOT confirmed not installed
  const malformedManage = createBaseService({
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') return {};
      return {};
    },
  });
  try {
    const res = await malformedManage.service.checkGateway('gw_1');
    assert.equal(res?.phase, 'failed');
    assert.equal(res?.installed, false);
    assert.equal(isPluginConfirmedNotInstalled(res), false);
    assert.equal(res?.errorMessage, 'Invalid plugins.manage list payload');
    assert.equal(
      evaluateGatewayRelayAccess({
        cloudSignedIn: true,
        hasRelay: true,
        status: 'connected',
        pluginUpdate: res,
      }).canSelectRelay,
      true,
    );
  } finally {
    malformedManage.service.dispose();
  }

  // 2. plugins.manage list returning { plugins: [] } -> confirmed not installed, locks Cloud Relay
  const confirmedEmpty = createBaseService({
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') return { plugins: [] };
      return {};
    },
  });
  try {
    const res = await confirmedEmpty.service.checkGateway('gw_1');
    assert.equal(res?.phase, 'up_to_date');
    assert.equal(res?.installed, false);
    assert.equal(isPluginConfirmedNotInstalled(res), true);
    assert.equal(
      evaluateGatewayRelayAccess({
        cloudSignedIn: true,
        hasRelay: true,
        status: 'connected',
        pluginUpdate: res,
      }).canSelectRelay,
      false,
    );
  } finally {
    confirmedEmpty.service.dispose();
  }

  // 3. -32601 fallback plugins.list returning {} -> failed, NOT confirmed not installed
  const malformedLegacy = createBaseService({
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw Object.assign(new Error('Method not found'), { code: -32601 });
      }
      if (method === 'plugins.list') return {};
      return {};
    },
  });
  try {
    const res = await malformedLegacy.service.checkGateway('gw_1');
    assert.equal(res?.phase, 'failed');
    assert.equal(isPluginConfirmedNotInstalled(res), false);
    assert.equal(res?.errorMessage, 'Invalid plugins.list payload');
  } finally {
    malformedLegacy.service.dispose();
  }

  // 4. timeout fallback plugins.list returning {} (when /status returns null/404) -> failed
  const malformedTimeout = createBaseService({
    onRpc: async (method, params) => {
      if (method === 'plugins.manage' && params?.action === 'list') {
        throw new Error("RPC request 'plugins.manage' with id 9 timed out after 12000ms");
      }
      if (method === 'plugins.list') return {};
      return {};
    },
    onRest: async () => null,
  });
  try {
    const res = await malformedTimeout.service.checkGateway('gw_1');
    assert.equal(res?.phase, 'failed');
    assert.equal(isPluginConfirmedNotInstalled(res), false);
    assert.equal(res?.errorMessage, 'Invalid plugins.list payload');
  } finally {
    malformedTimeout.service.dispose();
  }
});
