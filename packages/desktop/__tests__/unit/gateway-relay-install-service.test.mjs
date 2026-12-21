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
            return { ok: true, sha: 'deadbeef1234', capability_hash: 'hash_abc' };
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
        // Simulate mid-flow gateway ID migration from gw_local_1 -> relay_inst_cloud_9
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
    assert.equal(rpcCalls[0]?.params?.action, 'inspect');
    assert.equal(rpcCalls[1]?.params?.action, 'install');
    // Lookup by migrated gateway still returns the same done state via installId targetKey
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
  assert.deepEqual(s1?.consent?.deltaLines, ['net:outbound']);

  const s2 = await service.confirmInstall('gw_local_1', { acceptCapabilities: true });
  assert.equal(s2?.phase, 'scan_caution');
  assert.deepEqual(installParams[1]?.capability_consent, { sha: 'sha_123', hash: 'cap_456' });

  const s3 = await service.confirmInstall('gw_local_1', { acceptCapabilities: true, force: true });
  assert.equal(s3?.phase, 'done');
  assert.equal(installParams[2]?.force, true);
  service.dispose();
});

test('bind_only skips install/restart and handles 409 ALREADY_ENROLLED idempotently vs foreign conflict', async () => {
  let ownedIds = new Set(['inst_ours']);
  let enrolledInstance = 'inst_ours';
  let enrollCalls = 0;

  const service = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'enabled', nativeManageSupported: true } })],
    getClient: () => {
      throw new Error('must not call plugins.manage in bind_only mode');
    },
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) {
        return { enrolled: true, instanceId: enrolledInstance, installId: 'inst_hw_9' };
      }
      enrollCalls += 1;
      throw new Error('HTTP 409: ALREADY_ENROLLED');
    },
    onStateChange: () => {},
    t,
  });
  service.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'hf_pre_x', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => ownedIds,
  });

  const resOurs = await service.startInstall('gw_local_1');
  assert.equal(resOurs?.phase, 'done');
  assert.equal(resOurs?.steps.install, 'skipped');
  assert.equal(enrollCalls, 0);

  // Now simulate foreign account binding
  service.reset('gw_local_1');
  ownedIds = new Set();
  enrolledInstance = 'inst_foreign';
  const resForeign = await service.startInstall('gw_local_1');
  assert.equal(resForeign?.phase, 'conflict_409');
  assert.equal(resForeign?.conflictInstanceId, 'inst_foreign');
  service.dispose();
});

test('disabled plugin uses toggle enable=true path', async () => {
  const actions = [];
  const service = createGatewayRelayInstallService({
    getGateways: () => [makeGateway({ pluginUpdate: { installed: true, pluginStatus: 'disabled', nativeManageSupported: true } })],
    getClient: () => ({
      request: async (_m, p) => {
        actions.push(p);
        return { ok: true, restart_required: false, gateway_reloaded: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false };
      return { ok: true, instanceId: 'inst_t' };
    },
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
  assert.deepEqual(actions, [{ action: 'toggle', name: 'hermes-flux-relay', enable: true }]);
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
