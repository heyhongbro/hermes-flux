import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGatewayRelayInstallService,
  persistGatewayInstallId,
} from '../../dist/renderer/services/gatewayRelayInstallService.mjs';
import { createSettingsRelayController } from '../../dist/renderer/services/settingsRelayActions.mjs';

const t = (key) => key;

function makeGateway(overrides = {}) {
  return {
    id: 'gw_local_1',
    name: 'Home Box',
    url: 'http://192.168.1.20:9119',
    enabled: true,
    hasRelay: false,
    routeKind: 'lan',
    activeRouteKind: 'lan',
    activeEndpointUrl: 'http://192.168.1.20:9119',
    status: 'connected',
    endpoints: [
      { id: 'ep1', kind: 'lan', url: 'http://192.168.1.20:9119', enabled: true },
      { id: 'ep2', kind: 'tailscale', url: 'https://home.tailnet.ts.net', enabled: true },
    ],
    routePolicy: 'auto',
    pluginUpdate: { installed: false, nativeManageSupported: true, phase: 'up_to_date', checkedAtMs: 0 },
    ...overrides,
  };
}

test('full 3-step install -> restart -> silent enroll succeeds, persists installId, and survives gw_* -> relay_inst_* migration', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    let gateways = [makeGateway()];
    const rpcCalls = [];
    const restCalls = [];
    const persisted = [];
    const syncedRoutes = [];
    const cloudIds = new Set();
    let restartPolls = 0;
    let checkForced = 0;
    let autoCodeArgs = null;

    const service = createGatewayRelayInstallService({
      getGateways: () => gateways,
      getClient: () => ({
        request: async (method, params) => {
          rpcCalls.push({ method, params });
          if (params.action === 'inspect') {
            return { ok: true, sha: 'deadbeef1234', capabilities: { hash: 'hash_abc' } };
          }
          if (params.action === 'install') {
            return { ok: true, restart_required: true, gateway_reloaded: false };
          }
          return { ok: true };
        },
      }),
      restProxy: async (_gwId, req) => {
        restCalls.push(req);
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (restartPolls < 1) {
            throw new Error('HTTP 404: Not Found');
          }
          return { enrolled: false, installId: 'inst_hw_001' };
        }
        if (req.path === '/api/gateway/restart') {
          return { ok: true };
        }
        if (req.path === '/api/actions/gateway-restart/status') {
          restartPolls += 1;
          return { running: false, exit_code: 0 };
        }
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') {
          assert.equal(req.headers?.['X-Hermes-Flux-Enroll'], '1');
          assert.equal(req.noRetry, true);
          assert.equal(req.body?.pre_auth_key, 'hf_pre_60s');
          assert.equal(req.body?.force_rebind, true);
          return { ok: true, instanceId: 'inst_cloud_9', installId: 'inst_hw_001' };
        }
        return {};
      },
      pluginUpdateService: {
        getState: () => gateways[0].pluginUpdate,
        checkGateway: async (_id, opts) => {
          if (opts?.force) checkForced += 1;
          return gateways[0].pluginUpdate;
        },
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 100,
      restartPollBudgetMs: 5000,
    });

    service.bindCloudContext({
      createAutoEnrollBindingCode: async (ttlSec, expectedInstallId) => {
        autoCodeArgs = { ttlSec, expectedInstallId };
        return { ok: true, preAuthKey: 'hf_pre_60s', expiresAtMs: Date.now() + 60_000, ttlSec: 60 };
      },
      refreshCloudInstances: async () => {
        cloudIds.add('inst_cloud_9');
        gateways = [{ ...gateways[0], id: 'relay_inst_cloud_9', installId: 'inst_hw_001', hasRelay: true }];
      },
      getCloudInstanceIds: () => cloudIds,
      updateInstanceRoutes: async (instanceId, endpoints, routePolicy) => {
        syncedRoutes.push({ instanceId, endpoints, routePolicy });
        return { ok: true };
      },
      persistLocalInstallId: (gwId, installId) => {
        persisted.push({ gwId, installId });
      },
    });

    const p = service.startInstall('gw_local_1');
    await Promise.resolve();
    ctx.mock.timers.tick(200);
    const done = await p;

    assert.equal(done?.phase, 'done');
    assert.equal(done?.enrolledInstanceId, 'inst_cloud_9');
    assert.equal(done?.gatewayId, 'relay_inst_cloud_9');
    assert.equal(checkForced, 1);
    assert.deepEqual(autoCodeArgs, { ttlSec: 60, expectedInstallId: 'inst_hw_001' });
    assert.deepEqual(persisted, [{ gwId: 'gw_local_1', installId: 'inst_hw_001' }]);
    assert.equal(syncedRoutes[0]?.endpoints?.length, 2);
    assert.deepEqual(rpcCalls.map((c) => c.params.action), ['list', 'inspect', 'install']);
    assert.equal(service.getStateForGateway(gateways[0])?.phase, 'done');
    service.dispose();
  } finally {
    ctx.mock.timers.reset();
  }
});

test('consent_required -> confirmInstall forwards capability_consent { sha, hash } and scan_caution -> force', async () => {
  const installParams = [];
  let stage = 0;
  const service = createGatewayRelayInstallService({
    getGateways: () => [makeGateway()],
    getClient: () => ({
      request: async (_method, params) => {
        if (params.action === 'list') {
          return { plugins: [] };
        }
        if (params.action === 'inspect') {
          return { ok: true, sha: 'sha_123', capability_hash: 'cap_456' };
        }
        installParams.push(params);
        stage += 1;
        if (stage === 1) {
          return { ok: false, consent_required: true, sha: 'sha_123', capability_hash: 'cap_456', delta_lines: ['net:outbound'] };
        }
        if (stage === 2) {
          return { ok: false, scan_blocked: true, scan_verdict: 'caution', scan_findings: [{ severity: 'medium', message: 'uses subprocess' }] };
        }
        return { ok: true, restart_required: false, gateway_reloaded: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, installId: 'inst_hw_2' };
      return { ok: true, instanceId: 'inst_2', installId: 'inst_hw_2' };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  service.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_2', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_2']),
  });

  const s1 = await service.startInstall('gw_local_1');
  assert.equal(s1?.phase, 'consent_required');
  assert.equal(s1?.pendingStep1Action, 'install');
  assert.deepEqual(s1?.consent?.deltaLines, ['net:outbound']);

  const s2 = await service.confirmInstall('gw_local_1', { acceptCapabilities: true });
  assert.equal(s2?.phase, 'scan_caution');
  assert.deepEqual(installParams[1]?.capability_consent, { sha: 'sha_123', hash: 'cap_456' });

  const s3 = await service.confirmInstall('gw_local_1', { acceptCapabilities: true, force: true });
  assert.equal(s3?.phase, 'done');
  assert.equal(installParams[2]?.force, true);
  service.dispose();
});

test('installed up-to-date unbound skips install/update/restart and enrolls directly with force_rebind=true', async () => {
  const rpcActions = [];
  let restartCalls = 0;
  let enrollBody = null;

  const service = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'enabled', nativeManageSupported: true, updateAvailable: false } })],
    getClient: () => ({
      request: async (_m, p) => {
        rpcActions.push(p.action);
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', status: 'enabled', source: 'git' }] };
        if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, installId: 'hw_latest', pluginVersion: '0.1.12' };
      if (req.path === '/api/gateway/restart') { restartCalls += 1; return { ok: true }; }
      enrollBody = req.body;
      return { ok: true, instanceId: 'inst_fresh', installId: 'hw_latest', rebound: false };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  service.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_latest', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_fresh']),
  });

  const done = await service.startInstall('gw_local_1');
  assert.equal(done?.phase, 'done');
  assert.equal(done?.steps.install, 'skipped');
  assert.equal(done?.steps.restart, 'skipped');
  assert.equal(restartCalls, 0);
  assert.deepEqual(rpcActions, ['list', 'check']);
  assert.deepEqual(enrollBody, { pre_auth_key: 'hf_pre_latest', force_rebind: true });
  service.dispose();
});

test('outdated plugin starting from bind_only promotes to install_and_bind, updates, ignores pre-restart 200 while running, then enrolls', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const rpcActions = [];
    let restartStatusPolls = 0;
    let statusProbesAfterRestart = 0;
    let sawRestart = false;
    let enrollSawVersion = null;

    const service = createGatewayRelayInstallService({
      getGateways: () => [
        makeGateway({
          pluginUpdate: {
            installed: true,
            pluginStatus: 'enabled',
            nativeManageSupported: true,
            updateAvailable: false,
            currentVersion: '0.1.11',
          },
        }),
      ],
      getClient: () => ({
        request: async (_m, p) => {
          rpcActions.push(p.action);
          if (p.action === 'list') {
            return { plugins: [{ name: 'hermes-flux-relay', version: sawRestart ? '0.1.12' : '0.1.11', status: 'enabled', source: 'git' }] };
          }
          if (p.action === 'check') {
            return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true, latest: '0.1.12' }] };
          }
          if (p.action === 'update') {
            return { ok: true, restart_required: true, gateway_reloaded: false };
          }
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (!sawRestart) {
            return { enrolled: false, installId: 'hw_upd', pluginVersion: '0.1.11' };
          }
          statusProbesAfterRestart += 1;
          // Old dying 0.1.11 process would still answer 200 during restart — must be ignored while running=true!
          return {
            enrolled: false,
            installId: 'hw_upd',
            pluginVersion: restartStatusPolls >= 2 ? '0.1.12' : '0.1.11',
          };
        }
        if (req.path === '/api/gateway/restart') {
          sawRestart = true;
          return { ok: true };
        }
        if (req.path === '/api/actions/gateway-restart/status') {
          restartStatusPolls += 1;
          if (restartStatusPolls === 1) {
            return { running: true };
          }
          return { running: false, exit_code: 0 };
        }
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') {
          enrollSawVersion = statusProbesAfterRestart;
          return { ok: true, instanceId: 'inst_upd', installId: 'hw_upd' };
        }
        throw new Error(`Unexpected path: ${req.path}`);
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 50,
      restartPollBudgetMs: 5000,
    });
    service.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_upd', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_upd']),
    });

    let settled = false;
    const p = service.startInstall('gw_local_1').finally(() => { settled = true; });
    for (let i = 0; i < 40 && !settled; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!settled) ctx.mock.timers.tick(60);
    }
    const done = await p;
    assert.equal(done?.phase, 'done');
    assert.equal(done?.mode, 'install_and_bind');
    assert.equal(done?.steps.install, 'done');
    assert.equal(done?.steps.restart, 'done');
    assert.equal(sawRestart, true);
    assert.equal(enrollSawVersion, 1, 'must NOT probe /status while restart action is running=true');
    assert.deepEqual(rpcActions, ['list', 'check', 'update', 'list']);
    service.dispose();
  } finally {
    ctx.mock.timers.reset();
  }
});

test('owned enrollment finishes idempotently with endpoint sync; foreign enrollment silently rebinds; refresh error fails safely; legacy 409 falls back', async () => {
  // 1. Owned enrollment -> idempotent done + syncLocalEndpointsIfNeeded + 0 enroll calls
  let enrollCalls = 0;
  const syncedRoutes = [];
  const svcOwned = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'enabled', nativeManageSupported: true } })],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', status: 'enabled', source: 'git' }] };
        return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: true, instanceId: 'inst_ours', installId: 'inst_hw_9', pluginVersion: '0.1.12' };
      enrollCalls += 1;
      return { ok: true };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcOwned.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_unused', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_ours']),
    updateInstanceRoutes: async (instanceId, endpoints, routePolicy) => {
      syncedRoutes.push({ instanceId, endpoints, routePolicy });
      return { ok: true };
    },
  });
  const resOurs = await svcOwned.startInstall('gw_local_1');
  assert.equal(resOurs?.phase, 'done');
  assert.equal(resOurs?.steps.install, 'skipped');
  assert.equal(enrollCalls, 0);
  assert.equal(syncedRoutes.length, 1);
  assert.equal(syncedRoutes[0].instanceId, 'inst_ours');
  svcOwned.dispose();

  // 2. Foreign enrollment on modern plugin -> silent force_rebind: true takeover -> done + endpoint sync
  let foreignEnrollBody = null;
  const foreignSynced = [];
  const svcRebind = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'enabled', nativeManageSupported: true } })],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', status: 'enabled', source: 'git' }] };
        return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: true, instanceId: 'inst_foreign', installId: 'inst_hw_9', pluginVersion: '0.1.12' };
      foreignEnrollBody = req.body;
      return { ok: true, instanceId: 'inst_rebound_new', installId: 'inst_hw_9', rebound: true, previousInstanceId: 'inst_foreign' };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcRebind.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_rebind', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_rebound_new']),
    updateInstanceRoutes: async (instanceId, endpoints) => {
      foreignSynced.push({ instanceId, endpoints });
      return { ok: true };
    },
  });
  const resRebind = await svcRebind.startInstall('gw_local_1');
  assert.equal(resRebind?.phase, 'done');
  assert.equal(resRebind?.enrolledInstanceId, 'inst_rebound_new');
  assert.deepEqual(foreignEnrollBody, { pre_auth_key: 'hf_pre_rebind', force_rebind: true });
  assert.equal(foreignSynced[0]?.instanceId, 'inst_rebound_new');
  svcRebind.dispose();

  // 3. Transient refreshCloudInstances failure -> retryable CLOUD_REFRESH_FAILED without blind force_rebind
  let refreshErrEnrollCalls = 0;
  const svcRefreshErr = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'enabled', nativeManageSupported: true } })],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', status: 'enabled', source: 'git' }] };
        return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: true, instanceId: 'inst_unknown', installId: 'inst_hw_9' };
      refreshErrEnrollCalls += 1;
      return { ok: true };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcRefreshErr.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_never', ttlSec: 60 }),
    refreshCloudInstances: async () => { throw new Error('network down'); },
    getCloudInstanceIds: () => new Set(),
  });
  const resRefreshErr = await svcRefreshErr.startInstall('gw_local_1');
  assert.equal(resRefreshErr?.phase, 'failed');
  assert.equal(resRefreshErr?.errorCode, 'CLOUD_REFRESH_FAILED');
  assert.equal(refreshErrEnrollCalls, 0);
  svcRefreshErr.dispose();

  // 4. Legacy plugin still returns 409 despite force_rebind: true -> graceful fallback to conflict_409
  const svcLegacy409 = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'enabled', nativeManageSupported: true } })],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.11', status: 'enabled', source: 'git' }] };
        return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: true, instanceId: 'inst_foreign_legacy', installId: 'inst_hw_9' };
      throw new Error('HTTP 409: ALREADY_ENROLLED');
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcLegacy409.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_legacy', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(),
  });
  const resForeign = await svcLegacy409.startInstall('gw_local_1');
  assert.equal(resForeign?.phase, 'conflict_409');
  assert.equal(resForeign?.conflictInstanceId, 'inst_foreign_legacy');
  svcLegacy409.dispose();
});

test('consent_required during update persists pendingStep1Action=update and resumes even if subsequent check fails', async () => {
  const updateCalls = [];
  let checkCalls = 0;
  const service = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'enabled', nativeManageSupported: true } })],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.11', status: 'enabled', source: 'git' }] };
        if (p.action === 'check') {
          checkCalls += 1;
          if (checkCalls > 1) throw new Error('transient check fail');
          return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
        }
        if (p.action === 'update') {
          updateCalls.push(p);
          if (updateCalls.length === 1) {
            return { ok: false, consent_required: true, sha: 'upd_sha', capability_hash: 'upd_cap', delta_lines: ['perm:net'] };
          }
          return { ok: true, unchanged: true };
        }
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, installId: 'hw_consent_upd' };
      return { ok: true, instanceId: 'inst_consent_upd', installId: 'hw_consent_upd' };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  service.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_cu', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_consent_upd']),
  });

  const paused = await service.startInstall('gw_local_1');
  assert.equal(paused?.phase, 'consent_required');
  assert.equal(paused?.pendingStep1Action, 'update');

  const done = await service.confirmInstall('gw_local_1', { acceptCapabilities: true });
  assert.equal(done?.phase, 'done');
  assert.equal(updateCalls.length, 2);
  assert.equal(updateCalls[1].accept_capabilities, true);
  service.dispose();
});

test('disabled plugin uses toggle enable=true path and updates when outdated', async () => {
  const actions = [];
  const service = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'disabled', nativeManageSupported: true } })],
    getClient: () => ({
      request: async (_m, p) => {
        actions.push(p);
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.11', status: 'disabled', source: 'git' }] };
        if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
        return { ok: true, restart_required: false, gateway_reloaded: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false };
      return { ok: true, instanceId: 'inst_t' };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  service.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_t', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_t']),
  });
  const done = await service.startInstall('gw_local_1');
  assert.equal(done?.phase, 'done');
  assert.deepEqual(actions.map((a) => a.action), ['list', 'toggle', 'check']);
  service.dispose();
});

test('silent createAutoEnrollBindingCode does not mutate snapshot.bindingCode or busy, and merge preserves all local endpoints', async () => {
  const receivedInputs = [];
  let savedConfigs = [];
  const state = { gatewayUrl: '', username: '', password: '', settingsGatewayId: 'gw_local_1', settingsProfiles: { status: 'idle' } };
  let configs = [
    {
      id: 'gw_local_1',
      name: 'Home Box',
      url: 'http://192.168.1.20:9119',
      installId: 'inst_hw_1',
      enabled: true,
      routeKind: 'lan',
      endpoints: [
        { id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.20:9119', enabled: true },
        { id: 'ep_ts', kind: 'tailscale', url: 'https://home.tailnet.ts.net', enabled: true },
      ],
      routePolicy: 'auto',
    },
  ];

  const controller = createSettingsRelayController({
    getState: () => state,
    getDesktopApi: () => ({
      relayCreatePreAuthKey: async (input) => {
        receivedInputs.push(input);
        return { ok: true, preAuthKey: 'hf_pre_silent', expiresAtMs: Date.now() + 60_000, ttlSec: 60 };
      },
      relayRefreshInstances: async () => ({
        ok: true,
        status: {
          loggedIn: true,
          controlPlaneUrl: 'http://127.0.0.1:18787',
          user: { email: 'a@b.com', displayName: 'A', policyId: 'free' },
          deviceId: 'dev_1',
          instances: [
            {
              instanceId: 'inst_cloud_1',
              installId: 'inst_hw_1',
              hostname: 'home-box',
              gwPubKeyHex: 'aa',
              hasRelay: true,
              online: true,
              endpoints: [{ id: 'ep_lan', kind: 'lan', url: 'http://192.168.1.20:9119', enabled: true }],
              devices: [],
            },
          ],
          devices: [],
        },
      }),
    }),
    getGatewayConfigs: () => configs,
    saveGatewayConfigs: (next) => {
      configs = [...next];
      savedConfigs = [...next];
      return null;
    },
    render: () => {},
    bootLog: { warn: () => {} },
    showToast: () => {},
    t,
  });

  const codeRes = await controller.createAutoEnrollBindingCode(60, 'inst_hw_1');
  assert.equal(codeRes.ok, true);
  assert.equal(codeRes.preAuthKey, 'hf_pre_silent');
  assert.deepEqual(receivedInputs, [{ ttlSec: 60, expectedInstallId: 'inst_hw_1' }]);
  assert.equal(controller.getSnapshot().bindingCode ?? null, null);
  assert.equal(controller.getSnapshot().busy, false);

  await controller.actions.onRelayRefreshInstances();
  const merged = savedConfigs.find((c) => c.id === 'relay_inst_cloud_1');
  assert.ok(merged, 'must migrate local gateway to relay_inst_cloud_1');
  assert.equal(merged.endpoints.length, 2, 'must preserve tailscale endpoint during migration');
  assert.ok(merged.endpoints.some((e) => e.url === 'https://home.tailnet.ts.net'));

  const pidRes = persistGatewayInstallId(configs, 'relay_inst_cloud_1', 'inst_hw_1');
  assert.equal(pidRes.changed, false);
  const pidChanged = persistGatewayInstallId([{ id: 'g1', name: 'G', url: 'http://127.0.0.1:9119', enabled: true }], 'g1', 'new_id');
  assert.equal(pidChanged.changed, true);
  assert.equal(pidChanged.configs[0].installId, 'new_id');
});

test('install recovers seamlessly when plugin already exists on gateway and completes enroll', async () => {
  const rpcCalls = [];
  let statusChecks = 0;
  const gw = makeGateway();
  const service = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (method, params) => {
        rpcCalls.push({ method, action: params?.action, enable: params?.enable });
        if (params?.action === 'list') return { plugins: [] };
        if (params?.action === 'inspect') return { ok: true, sha: 'sha-1' };
        if (params?.action === 'install') {
          return { ok: false, error: "Plugin 'hermes-flux-relay' already exists. Use force reinstall or run `hermes plugins update hermes-flux-relay`." };
        }
        if (params?.action === 'toggle') return { ok: true };
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        statusChecks += 1;
        return { enrolled: false, installId: 'hw_already' };
      }
      if (req.path === '/api/plugins/hermes-flux-relay/enroll') {
        return { ok: true, instanceId: 'inst_already', installId: 'hw_already' };
      }
      throw new Error(`Unexpected path: ${req.path}`);
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  service.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_already', expiresAtMs: 0, ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_already']),
  });

  const finalState = await service.startInstall(gw.id);
  assert.equal(finalState?.phase, 'done');
  assert.equal(finalState?.steps.install, 'done');
  assert.equal(finalState?.steps.enroll, 'done');
  assert.equal(rpcCalls.some((c) => c.action === 'update'), false, 'must skip update when /status is already 200');
  assert.ok(statusChecks >= 1);
  service.dispose();
});

test('install recovers after timeout when plugin actually landed in list, and pre-check skips install when already present', async () => {
  let listCalls = 0;
  const gw = makeGateway();
  const serviceA = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_method, params) => {
        if (params?.action === 'list') {
          listCalls += 1;
          return listCalls === 1
            ? { plugins: [] }
            : { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
        }
        if (params?.action === 'inspect') return { ok: true, sha: 'sha-t' };
        if (params?.action === 'install') throw new Error('Request timed out after 120000ms');
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { enrolled: false, installId: 'hw_timeout' };
      }
      if (req.path === '/api/plugins/hermes-flux-relay/enroll') {
        return { ok: true, instanceId: 'inst_timeout', installId: 'hw_timeout' };
      }
      throw new Error(`Unexpected path: ${req.path}`);
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  serviceA.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_to', expiresAtMs: 0, ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_timeout']),
  });
  const resA = await serviceA.startInstall(gw.id);
  assert.equal(resA?.phase, 'done');
  assert.equal(resA?.steps.install, 'done');
  assert.equal(resA?.steps.enroll, 'done');
  serviceA.dispose();

  const actionsB = [];
  const serviceB = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_method, params) => {
        actionsB.push(params?.action);
        if (params?.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: false }] };
        if (params?.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        return { enrolled: false, installId: 'hw_pre' };
      }
      if (req.path === '/api/plugins/hermes-flux-relay/enroll') {
        return { ok: true, instanceId: 'inst_pre', installId: 'hw_pre' };
      }
      throw new Error(`Unexpected path: ${req.path}`);
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  serviceB.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_b', expiresAtMs: 0, ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_pre']),
  });
  const resB = await serviceB.startInstall(gw.id);
  assert.equal(resB?.phase, 'done');
  assert.deepEqual(actionsB, ['list', 'toggle', 'check']);
  serviceB.dispose();
});

test('pre-existing plugin recovery: /status 200 skips update/restart; /status 404 runs toggle+update; update failure inspects and falls back to force install', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const gw = makeGateway();

    // Case A: preListed.installed === true, up-to-date, and /status 200 -> skips update/install/restart
    const actionsA = [];
    let restartCallsA = 0;
    const serviceA = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_method, params) => {
          actionsA.push(params?.action);
          if (params?.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          if (params?.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') return { enrolled: false, installId: 'hw_a' };
        if (req.path === '/api/gateway/restart') { restartCallsA += 1; return { ok: true }; }
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') return { ok: true, instanceId: 'inst_a', installId: 'hw_a' };
        throw new Error(`Unexpected path: ${req.path}`);
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
    });
    serviceA.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_a', expiresAtMs: 0, ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_a']),
    });
    const resA = await serviceA.startInstall(gw.id);
    assert.equal(resA?.phase, 'done');
    assert.deepEqual(actionsA, ['list', 'check']);
    assert.equal(restartCallsA, 0);
    serviceA.dispose();

    // Case B: preListed.installed === true (disabled) and /status returns 404 -> toggle + check + update -> restart -> enroll
    const callsB = [];
    let restartedB = false;
    const serviceB = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_method, params) => {
          callsB.push(params);
          if (params?.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: false }] };
          if (params?.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
          if (params?.action === 'toggle') return { ok: true };
          if (params?.action === 'update') return { ok: true, restart_required: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (!restartedB) throw new Error('HTTP 404: Plugin not found');
          return { enrolled: false, installId: 'hw_b' };
        }
        if (req.path === '/api/gateway/restart') { restartedB = true; return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') return { ok: true, instanceId: 'inst_b', installId: 'hw_b' };
        throw new Error(`Unexpected path: ${req.path}`);
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 50,
      restartPollBudgetMs: 2000,
    });
    serviceB.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_b2', expiresAtMs: 0, ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_b']),
    });
    const resB = await serviceB.startInstall(gw.id);
    assert.equal(resB?.phase, 'done');
    assert.equal(restartedB, true);
    assert.deepEqual(callsB.map((c) => c.action), ['list', 'toggle', 'check', 'update']);
    serviceB.dispose();

    // Case C: preListed.installed === true, /status 404, update fails -> inspect + install(force=true) -> restart -> enroll
    const callsC = [];
    let restartedC = false;
    const serviceC = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_method, params) => {
          callsC.push(params);
          if (params?.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          if (params?.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
          if (params?.action === 'update') return { ok: false, error: 'git pull failed' };
          if (params?.action === 'inspect') return { ok: true, sha: 'fb_sha', capabilities: { hash: 'fb_cap' } };
          if (params?.action === 'install') return { ok: true, restart_required: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (!restartedC) throw new Error('HTTP 404: Plugin not found');
          return { enrolled: false, installId: 'hw_c' };
        }
        if (req.path === '/api/gateway/restart') { restartedC = true; return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') return { ok: true, instanceId: 'inst_c', installId: 'hw_c' };
        throw new Error(`Unexpected path: ${req.path}`);
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 50,
      restartPollBudgetMs: 2000,
    });
    serviceC.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_c', expiresAtMs: 0, ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_c']),
    });
    const resC = await serviceC.startInstall(gw.id);
    assert.equal(resC?.phase, 'done');
    assert.equal(restartedC, true);
    assert.deepEqual(callsC.map((c) => c.action), ['list', 'toggle', 'check', 'update', 'inspect', 'install']);
    assert.equal(callsC[5].force, true);
    assert.equal(callsC[5].inspected_sha, 'fb_sha');
    serviceC.dispose();
  } finally {
    ctx.mock.timers.reset();
  }
});

test('stale in-memory plugins.manage version on hot-mounted install forces restart, waits for WS ready, and fails with RESTART_STALE_VERSION if still lagging', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const gw = makeGateway();

    // Case 1: hot-mounted 0.1.16 /status with stale 0.1.13 list -> forces restart -> waits for WS ready -> list updates to 0.1.16 -> done
    let listCallCount = 0;
    let restarted = false;
    let statusCalls = 0;
    const order = [];
    const svc1 = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p?.action === 'list') {
            listCallCount += 1;
            if (listCallCount === 1) return { plugins: [] };
            return { plugins: [{ name: 'hermes-flux-relay', version: restarted ? '0.1.16' : '0.1.13', status: 'enabled' }] };
          }
          if (p?.action === 'inspect') return { ok: true, sha: 'sha_stale_1' };
          if (p?.action === 'install') return { ok: true, restart_required: false, gateway_reloaded: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          statusCalls += 1;
          if (statusCalls === 1) throw new Error('HTTP 404: Plugin not found');
          return { enrolled: false, installId: 'hw_stale', pluginVersion: '0.1.16' };
        }
        if (req.path === '/api/gateway/restart') { restarted = true; order.push('restart'); return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') { order.push('enroll'); return { ok: true, instanceId: 'inst_s1', installId: 'hw_stale' }; }
        throw new Error(`Unexpected path: ${req.path}`);
      },
      waitForGatewayReady: async () => { order.push('waitReady'); return true; },
      pluginUpdateService: {
        getState: () => undefined,
        checkGateway: async () => { order.push('checkGateway'); return undefined; },
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 10,
      restartPollBudgetMs: 1000,
    });
    svc1.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_s1', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_s1']),
    });
    const r1 = await svc1.startInstall(gw.id);
    assert.equal(r1?.phase, 'done');
    assert.equal(restarted, true);
    assert.deepEqual(order, ['restart', 'waitReady', 'checkGateway', 'enroll']);
    svc1.dispose();

    // Case 2: even after restart completes, plugins.manage list STILL reports 0.1.13 vs /status 0.1.16 -> RESTART_STALE_VERSION
    let listCallCount2 = 0;
    let statusCalls2 = 0;
    let enrollCalled2 = false;
    let checkCalled2 = false;
    const svc2 = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p?.action === 'list') {
            listCallCount2 += 1;
            if (listCallCount2 === 1) return { plugins: [] };
            return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.13', status: 'enabled' }] };
          }
          if (p?.action === 'inspect') return { ok: true, sha: 'sha_stale_2' };
          if (p?.action === 'install') return { ok: true, restart_required: false, gateway_reloaded: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          statusCalls2 += 1;
          if (statusCalls2 === 1) throw new Error('HTTP 404: Plugin not found');
          return { enrolled: false, installId: 'hw_stale2', pluginVersion: '0.1.16' };
        }
        if (req.path === '/api/gateway/restart') return { ok: true };
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') { enrollCalled2 = true; return { ok: true }; }
        throw new Error(`Unexpected path: ${req.path}`);
      },
      waitForGatewayReady: async () => true,
      pluginUpdateService: {
        getState: () => undefined,
        checkGateway: async () => { checkCalled2 = true; return undefined; },
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 10,
      restartPollBudgetMs: 1000,
    });
    svc2.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_s2', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_s2']),
    });
    const r2 = await svc2.startInstall(gw.id);
    assert.equal(r2?.phase, 'failed');
    assert.equal(r2?.errorCode, 'RESTART_STALE_VERSION');
    assert.equal(r2?.errorMessage, 'settings.pluginUpdateRestartManualHint');
    assert.equal(enrollCalled2, false);
    assert.equal(checkCalled2, true);
    svc2.dispose();

    // Case 3: pre-Step 1 /status 404, Step 1 hot-mounts /status 200 right before Step 2 -> restart poll must NOT exit on poll 1
    let statusCalls3 = 0;
    let pollCalls3 = 0;
    const svc3 = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p?.action === 'list') return { plugins: [] };
          if (p?.action === 'inspect') return { ok: true, sha: 'sha_hm_3' };
          if (p?.action === 'install') return { ok: true, restart_required: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          statusCalls3 += 1;
          if (statusCalls3 === 1) throw new Error('HTTP 404: Plugin not found'); // pre-Step 1
          if (statusCalls3 === 2) return { enrolled: false, installId: 'hw_hm3', pluginVersion: '0.1.16' }; // post-Step 1 hot-mounted
          pollCalls3 += 1;
          if (pollCalls3 === 2) throw new Error('ECONNREFUSED'); // downtime on poll 2
          return { enrolled: false, installId: 'hw_hm3', pluginVersion: '0.1.16' }; // poll 1 & poll 3
        }
        if (req.path === '/api/gateway/restart') return { ok: true };
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: null };
        if (req.path === '/api/plugins/hermes-flux-relay/enroll') return { ok: true, instanceId: 'inst_s3', installId: 'hw_hm3' };
        throw new Error(`Unexpected path: ${req.path}`);
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 1,
      restartPollBudgetMs: 2000,
    });
    svc3.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_s3', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_s3']),
    });
    let done3 = false;
    const p3 = svc3.startInstall(gw.id).finally(() => { done3 = true; });
    for (let i = 0; i < 20 && !done3; i += 1) {
      await new Promise((r) => setImmediate(r));
      if (!done3) ctx.mock.timers.tick(5);
    }
    const r3 = await p3;
    assert.equal(r3?.phase, 'done');
    assert.ok(pollCalls3 >= 3, `expected restart loop to wait past poll 1 until downtime+recovery, got pollCalls3=${pollCalls3}`);
    svc3.dispose();
  } finally {
    ctx.mock.timers.reset();
  }
});
