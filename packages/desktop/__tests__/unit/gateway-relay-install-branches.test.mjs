import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayRelayInstallService } from '../../dist/renderer/services/gatewayRelayInstallService.mjs';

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

test('branch coverage A: NO_CLIENT, INSPECT_FAILED, TOGGLE_FAILED, scan_blocked, CLOUD_UNAVAILABLE, PRE_AUTH_FAILED, PASSWORDLESS, list=null+owned409, retry', async () => {
  const gw = makeGateway();

  // 1. No client -> NO_CLIENT
  const svcNoClient = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => null,
    restProxy: async () => ({}),
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcNoClient.startInstall(gw.id))?.errorCode, 'NO_CLIENT');
  svcNoClient.dispose();

  // 2. Inspect returns ok:false -> INSPECT_FAILED
  const svcInspectFail = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => (p.action === 'list' ? { plugins: [] } : { ok: false, error: 'bad repo' }),
    }),
    restProxy: async () => { throw new Error('HTTP 404'); },
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcInspectFail.startInstall(gw.id))?.errorCode, 'INSPECT_FAILED');
  svcInspectFail.dispose();

  // 3. Disabled plugin toggle returns ok:false -> TOGGLE_FAILED
  const svcToggleFail = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => (p.action === 'list' ? { plugins: [{ name: 'hermes-flux-relay', enabled: false }] } : { ok: false, error: 'toggle denied' }),
    }),
    restProxy: async () => { throw new Error('HTTP 404'); },
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcToggleFail.startInstall(gw.id))?.errorCode, 'TOGGLE_FAILED');
  svcToggleFail.dispose();

  // 4. Already-exists thrown during install when /status is 200 -> skips update/restart and enrolls
  const svcExistsOk = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [] };
        if (p.action === 'inspect') return { ok: true, sha: 'ex_sha' };
        throw new Error('Plugin already exists');
      },
    }),
    restProxy: async (_id, req) => (req.path.endsWith('/status') ? { enrolled: false, installId: 'hw_ex' } : { ok: true, instanceId: 'inst_ex' }),
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcExistsOk.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_ex']),
  });
  assert.equal((await svcExistsOk.startInstall(gw.id))?.phase, 'done');
  svcExistsOk.dispose();

  // 5. Update throws timeout -> recovers cleanly when /status is 200; check fails + manifest throws -> still proceeds gracefully
  const svcUpdTimeout = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', source: 'user', version: '0.1.11', enabled: true }] };
        if (p.action === 'check') throw new Error('offline');
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => (req.path.endsWith('/status') ? { enrolled: false, installId: 'hw_ut', pluginVersion: '0.1.11' } : { ok: true, instanceId: 'inst_ut', installId: 'hw_ut' }),
    fetchLatestManifest: async () => { throw new Error('no internet'); },
    onStateChange: () => {},
    t,
  });
  svcUpdTimeout.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_ut']),
  });
  assert.equal((await svcUpdTimeout.startInstall(gw.id))?.phase, 'done');
  svcUpdTimeout.dispose();

  // 6. Install returns scan_blocked (dangerous) & retry
  const svcScanBlock = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [] };
        if (p.action === 'inspect') return { ok: true, sha: 'sb_sha' };
        return { ok: false, scan_blocked: true, scan_verdict: 'dangerous', scan_findings: [{ message: 'danger' }], error: 'blocked' };
      },
    }),
    restProxy: async () => { throw new Error('HTTP 404'); },
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcScanBlock.startInstall(gw.id))?.phase, 'scan_blocked');
  svcScanBlock.dispose();

  // 7. Missing cloudCtx -> CLOUD_UNAVAILABLE; preAuth fail -> PRE_AUTH_FAILED; passwordless_remote -> PASSWORDLESS_REMOTE_FORBIDDEN
  const svcNoCloud = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => (p.action === 'list' ? { plugins: [{ name: 'hermes-flux-relay', enabled: true }] } : { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] }),
    }),
    restProxy: async () => ({ enrolled: false }),
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcNoCloud.startInstall(gw.id))?.errorCode, 'CLOUD_UNAVAILABLE');
  svcNoCloud.dispose();

  const svcPreAuthFail = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => (p.action === 'list' ? { plugins: [{ name: 'hermes-flux-relay', enabled: true }] } : { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] }),
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false };
      throw new Error('PASSWORDLESS_REMOTE_FORBIDDEN');
    },
    onStateChange: () => {},
    t,
  });
  svcPreAuthFail.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: false, message: 'quota' }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(),
  });
  assert.equal((await svcPreAuthFail.startInstall(gw.id))?.errorCode, 'PRE_AUTH_FAILED');
  svcPreAuthFail.reset(gw.id);
  svcPreAuthFail.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(),
  });
  assert.equal((await svcPreAuthFail.startInstall(gw.id))?.errorCode, 'PASSWORDLESS_REMOTE_FORBIDDEN');
  svcPreAuthFail.dispose();

  // 8. list fails (null) + /status 200 -> treatAsInstalled; enroll 409 owned -> idempotent done; install returns ok:false -> INSTALL_FAILED
  const svcListNull = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') throw new Error('Method not found');
        return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, instanceId: 'inst_own409', installId: 'hw_own409' };
      throw new Error('HTTP 409: ALREADY_ENROLLED');
    },
    onStateChange: () => {},
    t,
  });
  svcListNull.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_own409']),
  });
  assert.equal((await svcListNull.startInstall(gw.id))?.phase, 'done');
  svcListNull.dispose();

  const svcInstallFail = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [] };
        if (p.action === 'inspect') return { ok: true, sha: 'if_sha' };
        return { ok: false, error: 'disk full' };
      },
    }),
    restProxy: async () => { throw new Error('HTTP 404'); },
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcInstallFail.startInstall(gw.id))?.errorCode, 'INSTALL_FAILED');
  svcInstallFail.dispose();

  // 9. Update returns ok:true, unchanged:true on outdated plugin -> skips restart
  let restartCalls9 = 0;
  const svcUnchanged = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
        if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
        return { ok: true, unchanged: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, installId: 'hw_u', pluginVersion: '0.1.12' };
      if (req.path === '/api/gateway/restart') { restartCalls9 += 1; return { ok: true }; }
      return { ok: true, instanceId: 'inst_u', installId: 'hw_u' };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcUnchanged.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_u']),
  });
  assert.equal((await svcUnchanged.startInstall(gw.id))?.phase, 'done');
  assert.equal(restartCalls9, 0);
  svcUnchanged.dispose();

  // 10. Restart POST error -> fail('restart')
  const svcRestartPostErr = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
        if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
        return { ok: true, restart_required: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, pluginVersion: '0.1.11' };
      if (req.path === '/api/gateway/restart') throw new Error('restart rejected');
      return { ok: true };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcRestartPostErr.startInstall(gw.id))?.steps.restart, 'error');
  svcRestartPostErr.dispose();

  // 11. Restart failure (linger not enabled)
  const svcRestartFail = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
        if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
        return { ok: true, restart_required: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') return { enrolled: false, pluginVersion: '0.1.11' };
      if (req.path === '/api/gateway/restart') return { ok: true };
      if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 1, error: 'linger is not enabled' };
      return { ok: true };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
    pollIntervalMs: 10,
    restartPollBudgetMs: 100,
  });
  assert.equal((await svcRestartFail.startInstall(gw.id))?.errorCode, 'RESTART_FAILED');
  svcRestartFail.dispose();
});

test('branch coverage B: restart timeout, downtime recovery, and update timeout fallback', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const gw = makeGateway();

    // 1. Restart timeout when /status never recovers
    const svcTimeout = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [] };
          if (p.action === 'inspect') return { ok: true, sha: 'to_sha' };
          if (p.action === 'install') throw new Error('Plugin already exists');
          if (p.action === 'toggle') return { ok: true, restart_required: false };
          return { ok: true, restart_required: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path.endsWith('/status')) throw new Error('HTTP 404');
        return { ok: true };
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 10,
      restartPollBudgetMs: 25,
    });
    const pTo = svcTimeout.startInstall(gw.id);
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setImmediate(r));
      ctx.mock.timers.tick(15);
    }
    assert.equal((await pTo)?.errorCode, 'RESTART_TIMEOUT');
    svcTimeout.dispose();

    // 2. Update throws non-timeout -> inspect + install; restart action missing (404) -> /status downtime then recovery -> done
    let restartSeen = 0;
    let statusCalls = 0;
    let nowClock = 1000;
    const svcDowntime = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
          if (p.action === 'update') throw new Error('update exploded');
          if (p.action === 'inspect') return { ok: true, sha: 'dt_sha', capabilities: { hash: 'dt_cap' } };
          if (p.action === 'install') return { ok: true, restart_required: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          statusCalls += 1;
          if (restartSeen > 0 && statusCalls === 3) throw new Error('ECONNREFUSED');
          return { enrolled: false, installId: 'hw_dt', pluginVersion: '0.1.11' };
        }
        if (req.path === '/api/gateway/restart') { restartSeen += 1; return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') throw new Error('404 no action endpoint');
        return { ok: true, instanceId: 'inst_dt', installId: 'hw_dt' };
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      now: () => nowClock,
      pollIntervalMs: 1,
      restartPollBudgetMs: 500,
    });
    svcDowntime.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_dt']),
    });
    let done = false;
    const pDt = svcDowntime.startInstall(gw.id).finally(() => { done = true; });
    for (let i = 0; i < 30 && !done; i += 1) {
      await new Promise((r) => setImmediate(r));
      nowClock += 5;
      if (!done) ctx.mock.timers.tick(5);
    }
    assert.equal((await pDt)?.phase, 'done');
    svcDowntime.dispose();
  } finally {
    ctx.mock.timers.reset();
  }
});

test('branch coverage C: remaining defensive branches (array list, inspect/update edge cases, pendingStep1Action=install, refresh catch, retry with consent, dispose)', async () => {
  const gw = makeGateway({ installId: 'hw_c_id', endpoints: [], url: 'http://192.168.1.99:9119' });

  // 1. Array response from plugins.manage list + unknown entry + disabled status string + toggle catch + update returns null
  const svcArr = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') {
          return [null, { key: 'other' }, { slug: 'hermes-flux-relay', status: 'disabled' }];
        }
        if (p.action === 'toggle') return { ok: true, restart_required: false };
        if (p.action === 'check') return { check_results: [] };
        if (p.action === 'update') return null;
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, installId: 'hw_c_id' };
      return { ok: true, instanceId: 'inst_arr', installId: 'hw_c_id' };
    },
    pluginUpdateService: {
      getState: () => undefined,
      checkGateway: async () => { throw new Error('bust fail'); },
    },
    fetchLatestManifest: async () => ({ version: '9.9.9', tag: 'v9.9.9' }),
    onStateChange: () => {},
    t,
  });
  svcArr.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => { throw new Error('post-enroll refresh fail'); },
    getCloudInstanceIds: () => new Set(),
    updateInstanceRoutes: async () => { throw new Error('sync fail'); },
  });
  assert.equal((await svcArr.startInstall(gw.id))?.phase, 'done');
  svcArr.dispose();

  // 2. pendingStep1Action='install' resume via retry() after consent_required + scan_caution + fallback inspect fail
  let stage = 0;
  const svcResumeInstall = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [] };
        if (p.action === 'inspect') return { ok: true, commit: 'commit_abc', capability_hash: 'cap_c' };
        stage += 1;
        if (stage === 1) {
          return { ok: false, consent_required: true, delta: { net: ['outbound'] }, delta_lines: ['net:out'] };
        }
        return { ok: true, restart_required: false, gateway_reloaded: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, installId: 'hw_c_id' };
      return null;
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcResumeInstall.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(),
  });
  const paused = await svcResumeInstall.startInstall(gw.id);
  assert.equal(paused?.phase, 'consent_required');
  const resumed = await svcResumeInstall.retry(gw.id);
  assert.equal(resumed?.phase, 'done');
  svcResumeInstall.dispose();

  // 3. Fallback install after update failure when inspect returns ok:false -> INSPECT_FAILED
  const svcFbInspectFail = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ id: 'hermes-flux-relay', status: 'enabled' }] };
        if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
        if (p.action === 'update') return { ok: false };
        if (p.action === 'inspect') return { ok: false };
        return { ok: true };
      },
    }),
    restProxy: async () => ({ enrolled: false }),
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  assert.equal((await svcFbInspectFail.startInstall(gw.id))?.errorCode, 'INSPECT_FAILED');
  svcFbInspectFail.dispose();

  // 4. install returns ok:false already exists when /status 200 -> recovers cleanly
  const svcRetExists = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [] };
        if (p.action === 'inspect') return { ok: true, sha: '' };
        if (p.action === 'install') return { ok: false, error: 'Plugin already installed' };
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => (req.path.endsWith('/status') ? { enrolled: false, installId: 'hw_c_id' } : { ok: true, instanceId: 'inst_re' }),
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcRetExists.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_re']),
  });
  assert.equal((await svcRetExists.startInstall(gw.id))?.phase, 'done');
  svcRetExists.dispose();

  // 5. install timeout where post-list fails and /status is 200 -> recovers cleanly
  const svcTimeoutStatus = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') throw new Error('no list');
        if (p.action === 'inspect') return { ok: true, sha: 'ts_sha' };
        if (p.action === 'install') throw new Error('ETIMEDOUT');
        return { ok: true };
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) return { enrolled: false, installId: 'hw_c_id' };
      return { ok: true, instanceId: 'inst_ts' };
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svcTimeoutStatus.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_ts']),
  });
  assert.equal((await svcTimeoutStatus.startInstall(gw.id))?.phase, 'done');
  svcTimeoutStatus.dispose();

  // 6. Legacy 409 where re-probe /status throws -> conflict_409 with null conflictInstanceId
  const svc409ReprobeFail = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => (p.action === 'list' ? { plugins: [{ name: 'hermes-flux-relay', enabled: true }] } : { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] }),
    }),
    restProxy: async (_id, req) => {
      if (req.path.endsWith('/status')) {
        if (req._once) throw new Error('status gone');
        return { enrolled: false };
      }
      throw new Error('HTTP 409: ALREADY_ENROLLED');
    },
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  svc409ReprobeFail.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => { throw new Error('cloud fail'); },
    getCloudInstanceIds: () => new Set(),
  });
  assert.equal((await svc409ReprobeFail.startInstall(gw.id))?.phase, 'conflict_409');
  svc409ReprobeFail.dispose();

  // 7. Concurrent inFlight deduplication + dispose cancels active timer
  const svcInFlight = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
        return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] };
      },
    }),
    restProxy: async () => ({ enrolled: false }),
    fetchLatestManifest: async () => null,
    onStateChange: () => {},
    t,
  });
  const [r1, r2] = await Promise.all([svcInFlight.startInstall(gw.id), svcInFlight.startInstall(gw.id)]);
  assert.equal(r1?.errorCode, 'CLOUD_UNAVAILABLE');
  assert.equal(r2?.errorCode, 'CLOUD_UNAVAILABLE');
  assert.equal(await svcInFlight.startInstall('missing_gw'), undefined);
  assert.ok(svcInFlight.getStatesMap().size >= 1);
  svcInFlight.dispose();
  assert.equal(await svcInFlight.startInstall(gw.id), undefined);
});

test('branch coverage D: update timeout, scan_caution force resume, install non-timeout error, timeout+404->update, ok:false exists+404, versionChanged restart', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  try {
    const gw = makeGateway({ installId: 'hw_d', url: 'http://192.168.1.50:9119' });

    // 1. Update scan_caution -> confirmInstall with force=true
    let updCount = 0;
    const svcUpdForce = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
          if (p.action === 'update') {
            updCount += 1;
            if (updCount === 1) return { ok: false, scan_blocked: true, scan_verdict: 'caution', scan_findings: [{ message: 'warn' }] };
            return { ok: true, unchanged: true };
          }
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => (req.path === '/api/plugins/hermes-flux-relay/status' ? { enrolled: false, installId: 'hw_d' } : { ok: true, instanceId: 'inst_uf' }),
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
    });
    svcUpdForce.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_uf']),
    });
    assert.equal((await svcUpdForce.startInstall(gw.id))?.phase, 'scan_caution');
    assert.equal((await svcUpdForce.confirmInstall(gw.id, { acceptCapabilities: true, force: true }))?.phase, 'done');
    svcUpdForce.dispose();

    // 2. Update throws timeout -> /status 200 & restart completes via versionChanged
    let updToStage = 0;
    let nowClock = 1000;
    const svcUpdTo = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
          if (p.action === 'update') throw new Error('timed out');
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          updToStage += 1;
          return { enrolled: false, installId: 'hw_d', pluginVersion: updToStage >= 3 ? '0.1.12' : '0.1.11' };
        }
        if (req.path === '/api/gateway/restart') return { ok: true };
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: null };
        return { ok: true, instanceId: 'inst_uto' };
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      now: () => nowClock,
      pollIntervalMs: 1,
      restartPollBudgetMs: 200,
    });
    svcUpdTo.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_uto']),
    });
    let doneTo = false;
    const pTo = svcUpdTo.startInstall(gw.id).finally(() => { doneTo = true; });
    for (let i = 0; i < 20 && !doneTo; i += 1) {
      await new Promise((r) => setImmediate(r));
      nowClock += 5;
      if (!doneTo) ctx.mock.timers.tick(5);
    }
    assert.equal((await pTo)?.phase, 'done');
    svcUpdTo.dispose();

    // 3. Install throws non-Error string -> fails install; install timeout with postListed=true & /status=404 -> toggle+update;
    //    install returns ok:false already exists & /status=404 -> toggle+update
    const svcStrErr = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [] };
          if (p.action === 'inspect') return { ok: true, sha: 's' };
          throw 'boom_string';
        },
      }),
      restProxy: async () => { throw new Error('HTTP 404'); },
      onStateChange: () => {},
      t,
    });
    assert.equal((await svcStrErr.startInstall(gw.id))?.phase, 'failed');
    svcStrErr.dispose();

    let listCall4 = 0;
    let restarted4 = false;
    const svcTo404 = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') {
            listCall4 += 1;
            return listCall4 === 1 ? { plugins: [] } : { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          }
          if (p.action === 'inspect') return { ok: true, sha: 's4' };
          if (p.action === 'install') throw new Error('abort');
          if (p.action === 'update') return { ok: true, restart_required: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (!restarted4) throw new Error('HTTP 404');
          return { enrolled: false, installId: 'hw_d' };
        }
        if (req.path === '/api/gateway/restart') { restarted4 = true; return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        return { ok: true, instanceId: 'inst_to404' };
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      now: () => nowClock,
      pollIntervalMs: 1,
      restartPollBudgetMs: 200,
    });
    svcTo404.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_to404']),
    });
    let done4 = false;
    const p4 = svcTo404.startInstall(gw.id).finally(() => { done4 = true; });
    for (let i = 0; i < 20 && !done4; i += 1) {
      await new Promise((r) => setImmediate(r));
      nowClock += 5;
      if (!done4) ctx.mock.timers.tick(5);
    }
    assert.equal((await p4)?.phase, 'done');
    svcTo404.dispose();

    let restarted5 = false;
    const svcRetExists404 = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [] };
          if (p.action === 'inspect') return { ok: true, sha: 's5' };
          if (p.action === 'install') return { ok: false, error: 'already exists' };
          if (p.action === 'toggle') throw new Error('toggle unsupported');
          if (p.action === 'update') return { ok: true, restart_required: true };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (!restarted5) throw new Error('HTTP 404');
          return { enrolled: false, installId: 'hw_d' };
        }
        if (req.path === '/api/gateway/restart') { restarted5 = true; return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        return { ok: true, instanceId: 'inst_re404' };
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      now: () => nowClock,
      pollIntervalMs: 1,
      restartPollBudgetMs: 200,
    });
    svcRetExists404.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_re404']),
    });
    let done5 = false;
    const p5 = svcRetExists404.startInstall(gw.id).finally(() => { done5 = true; });
    for (let i = 0; i < 20 && !done5; i += 1) {
      await new Promise((r) => setImmediate(r));
      nowClock += 5;
      if (!done5) ctx.mock.timers.tick(5);
    }
    assert.equal((await p5)?.phase, 'done');
    svcRetExists404.dispose();

    // 4. Update throws timeout while /status also throws 404 -> triggers restart & completes
    let restarted6 = false;
    const svcUpdTo404 = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
          if (p.action === 'update') throw new Error('timed out');
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (!restarted6) throw new Error('HTTP 404');
          return { enrolled: false };
        }
        if (req.path === '/api/gateway/restart') { restarted6 = true; return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        return { ok: true, instanceId: 'inst_ut404' };
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      now: () => nowClock,
      pollIntervalMs: 1,
      restartPollBudgetMs: 200,
    });
    svcUpdTo404.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_ut404']),
    });
    let done6 = false;
    const p6 = svcUpdTo404.startInstall(gw.id).finally(() => { done6 = true; });
    for (let i = 0; i < 20 && !done6; i += 1) {
      await new Promise((r) => setImmediate(r));
      nowClock += 5;
      if (!done6) ctx.mock.timers.tick(5);
    }
    assert.equal((await p6)?.phase, 'done');
    svcUpdTo404.dispose();

    // 5. Install timeout when postList=empty and /status=404 -> rethrows install timeout
    const svcToReThrow = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [] };
          if (p.action === 'inspect') return { ok: true, sha: 'r' };
          throw new Error('Request timed out');
        },
      }),
      restProxy: async () => { throw new Error('HTTP 404'); },
      onStateChange: () => {},
      t,
    });
    assert.equal((await svcToReThrow.startInstall(gw.id))?.phase, 'failed');
    svcToReThrow.dispose();

    // 6. Toggle failure inside ensurePluginEnabledForInstall + restart error message empty fallback
    const svcTglErr = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', enabled: true }] };
          if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: true }] };
          return { ok: true, restart_required: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') return { enrolled: false };
        if (req.path === '/api/gateway/restart') return { ok: true };
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 2 };
        return { ok: true };
      },
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
      pollIntervalMs: 1,
      restartPollBudgetMs: 200,
    });
    assert.equal((await svcTglErr.startInstall(gw.id))?.errorCode, 'RESTART_FAILED');
    svcTglErr.dispose();

    // 7. Owned enrolled without installId on status + no gateway.installId
    const gwNoId = makeGateway({ installId: undefined, url: 'http://192.168.1.77:9119' });
    const svcOwnedNoId = createGatewayRelayInstallService({
      getGateways: () => [gwNoId],
      getClient: () => ({
        request: async (_m, p) => (p.action === 'list' ? { plugins: [{ name: 'hermes-flux-relay', enabled: true }] } : { check_results: [{ name: 'hermes-flux-relay', class: 'git', update_available: false }] }),
      }),
      restProxy: async () => ({ enrolled: true, instanceId: 'inst_noid' }),
      fetchLatestManifest: async () => null,
      onStateChange: () => {},
      t,
    });
    svcOwnedNoId.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_noid']),
    });
    assert.equal((await svcOwnedNoId.startInstall(gwNoId.id))?.phase, 'done');
    svcOwnedNoId.dispose();
  } finally {
    ctx.mock.timers.reset();
  }
});

test('already-exists fallback removes and reinstalls after inspect, handles remove failure when /status alive, clears pendingStep1Action on fail, and matches list key', async (ctx) => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let nowClock = 10_000;
    const gw = makeGateway({ id: 'gw_h2', name: 'h2', url: 'https://fn.hermesflux.com:1520' });

    // 1. Existing plugin (matched via key while name is display title):
    //    update fails -> inspect -> install(force:true) returns already exists -> remove -> install succeeds -> restart -> enroll done
    const actions1 = [];
    let removed1 = false;
    let restarted1 = false;
    const svcRemoveReinstall = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          actions1.push(p.action);
          if (p.action === 'list') {
            return { plugins: [{ name: 'Hermes Flux Relay', key: 'hermes-flux-relay', version: restarted1 ? '0.1.12' : '0.1.11', source: 'user', enabled: true }] };
          }
          if (p.action === 'check') {
            return { check_results: [{ name: 'hermes-flux-relay', class: 'manual', current: '0.1.11', latest: null, update_available: false }] };
          }
          if (p.action === 'update') {
            return { ok: false, error: 'manual install cannot update' };
          }
          if (p.action === 'inspect') {
            return { ok: true, sha: 'sha_0112' };
          }
          if (p.action === 'install') {
            if (!removed1) {
              return { ok: false, error: "Plugin 'hermes-flux-relay' already exists. Use force reinstall or run `hermes plugins update hermes-flux-relay`." };
            }
            return { ok: true, restart_required: true };
          }
          if (p.action === 'remove') {
            assert.equal(p.name, 'hermes-flux-relay');
            removed1 = true;
            return { ok: true };
          }
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (!restarted1) throw new Error('HTTP 404');
          return { enrolled: false, pluginVersion: '0.1.12' };
        }
        if (req.path === '/api/gateway/restart') { restarted1 = true; return { ok: true }; }
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        return { ok: true, instanceId: 'inst_reinstalled', installId: 'install_h2_001' };
      },
      fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
      onStateChange: () => {},
      t,
      now: () => nowClock,
      pollIntervalMs: 1,
      restartPollBudgetMs: 200,
    });
    svcRemoveReinstall.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_reinstalled']),
    });
    let done1 = false;
    const p1 = svcRemoveReinstall.startInstall(gw.id).finally(() => { done1 = true; });
    for (let i = 0; i < 25 && !done1; i += 1) {
      await new Promise((r) => setImmediate(r));
      nowClock += 5;
      if (!done1) ctx.mock.timers.tick(5);
    }
    const r1 = await p1;
    assert.equal(r1?.phase, 'done');
    assert.equal(actions1.includes('remove'), true);
    assert.ok(actions1.indexOf('inspect') < actions1.indexOf('remove'), 'inspect must succeed before remove');
    assert.ok(actions1.indexOf('remove') < actions1.lastIndexOf('install'), 'reinstall must follow remove');
    assert.ok(r1?.technicalLog?.some((l) => l.includes('manual install cannot update')), 'technicalLog must record update error');
    svcRemoveReinstall.dispose();

    // 2. When remove also fails while /status is alive -> proceeds cleanly to Step 3 enroll
    const svcRemoveFailMounted = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          if (p.action === 'list') return { plugins: [{ name: 'hermes-flux-relay', version: '0.1.11', source: 'user', enabled: true }] };
          if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'manual', current: '0.1.11', update_available: false }] };
          if (p.action === 'update') return { ok: false, error: 'cannot update' };
          if (p.action === 'inspect') return { ok: true, sha: 'sha_0112' };
          if (p.action === 'install') return { ok: false, error: "Plugin 'hermes-flux-relay' already exists." };
          if (p.action === 'remove') return { ok: false, error: 'cannot remove' };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') return { enrolled: false, pluginVersion: '0.1.11' };
        if (req.path === '/api/gateway/restart') return { ok: true };
        if (req.path === '/api/actions/gateway-restart/status') return { running: false, exit_code: 0 };
        return { ok: true, instanceId: 'inst_mounted_fallback', installId: 'install_h2_002' };
      },
      fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
      onStateChange: () => {},
      t,
      now: () => nowClock,
      pollIntervalMs: 1,
      restartPollBudgetMs: 200,
    });
    svcRemoveFailMounted.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_mounted_fallback']),
    });
    let done2 = false;
    const p2 = svcRemoveFailMounted.startInstall(gw.id).finally(() => { done2 = true; });
    for (let i = 0; i < 25 && !done2; i += 1) {
      await new Promise((r) => setImmediate(r));
      nowClock += 5;
      if (!done2) ctx.mock.timers.tick(5);
    }
    const r2 = await p2;
    assert.equal(r2?.phase, 'done');
    assert.ok(r2?.technicalLog?.some((l) => l.includes('remove failed but /status is mounted')));
    svcRemoveFailMounted.dispose();

    // 3. Failure clears pendingStep1Action so retry() re-runs live list detection instead of repeating stale install
    let attempt = 0;
    const retryActions = [];
    const svcRetryResets = createGatewayRelayInstallService({
      getGateways: () => [gw],
      getClient: () => ({
        request: async (_m, p) => {
          retryActions.push(p.action);
          if (p.action === 'list') {
            return attempt === 0
              ? { plugins: [] }
              : { plugins: [{ name: 'hermes-flux-relay', version: '0.1.12', source: 'git', enabled: true }] };
          }
          if (p.action === 'inspect') return { ok: true, sha: 'sha_0112' };
          if (p.action === 'install') return { ok: false, error: 'transient failure' };
          if (p.action === 'check') return { check_results: [{ name: 'hermes-flux-relay', class: 'git', current: '0.1.12', latest: '0.1.12', update_available: false }] };
          return { ok: true };
        },
      }),
      restProxy: async (_id, req) => {
        if (req.path === '/api/plugins/hermes-flux-relay/status') {
          if (attempt === 0) throw new Error('HTTP 404');
          return { enrolled: false, pluginVersion: '0.1.12' };
        }
        return { ok: true, instanceId: 'inst_retried', installId: 'install_h2_003' };
      },
      fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
      onStateChange: () => {},
      t,
    });
    svcRetryResets.bindCloudContext({
      createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
      refreshCloudInstances: async () => {},
      getCloudInstanceIds: () => new Set(['inst_retried']),
    });
    const firstTry = await svcRetryResets.startInstall(gw.id);
    assert.equal(firstTry?.phase, 'failed');
    assert.equal(firstTry?.pendingStep1Action, null);

    attempt = 1;
    retryActions.length = 0;
    const secondTry = await svcRetryResets.retry(gw.id);
    assert.equal(secondTry?.phase, 'done');
    assert.equal(retryActions[0], 'list', 'retry must re-run live list detection');
    svcRetryResets.dispose();
  } finally {
    ctx.mock.timers.reset();
  }
});

test('Hermes v0.23.2 not enabled status toggles with key and hot-mounts /status without update or restart; unknown status gets defense-in-depth toggle', async () => {
  const gw = makeGateway({ id: 'gw_h2_docker', name: 'h2', url: 'https://fn.hermesflux.com:1520' });

  // 1. Exact h2 scenario: status='not enabled', /status 404 before toggle -> 200 after toggle (hot-mount)
  let enabled1 = false;
  const rpc1 = [];
  const rest1 = [];
  const svcNotEnabled = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        rpc1.push(p);
        if (p.action === 'list') {
          return {
            plugins: [{
              name: 'hermes-flux-relay',
              key: 'hermes-flux-relay',
              version: '0.1.12',
              status: enabled1 ? 'enabled' : 'not enabled',
              source: 'git',
            }],
          };
        }
        if (p.action === 'toggle') {
          assert.equal(p.enable, true);
          assert.equal(p.name, 'hermes-flux-relay');
          assert.equal(p.key, 'hermes-flux-relay');
          enabled1 = true;
          return { ok: true, restart_required: false };
        }
        if (p.action === 'check') {
          return {
            check_results: [{
              name: 'hermes-flux-relay',
              class: 'git',
              current: '0.1.12',
              latest: '0.1.12',
              update_available: false,
            }],
          };
        }
        throw new Error(`Unexpected RPC action: ${p.action}`);
      },
    }),
    restProxy: async (_id, req) => {
      rest1.push(`${req.method} ${req.path}`);
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        if (!enabled1) throw new Error('HTTP 404: Plugin not found');
        return { enrolled: false, pluginVersion: '0.1.12' };
      }
      if (req.path === '/api/gateway/restart') {
        assert.fail('must NOT restart gateway when toggle hot-mounted /status 200');
      }
      return { ok: true, instanceId: 'inst_h2_hot', installId: 'install_h2_hot' };
    },
    fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
    onStateChange: () => {},
    t,
  });
  svcNotEnabled.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_h2_hot']),
  });
  const res1 = await svcNotEnabled.startInstall(gw.id);
  assert.equal(res1?.phase, 'done');
  assert.deepEqual(rpc1.map((p) => p.action), ['list', 'toggle', 'check']);
  assert.equal(rest1.some((line) => line.includes('/api/gateway/restart')), false);
  assert.ok(res1?.technicalLog?.some((l) => l.includes('post-toggle /status 200 (hot-mounted)')));
  assert.ok(res1?.technicalLog?.some((l) => l.includes('status=not enabled')));
  svcNotEnabled.dispose();

  // 2. Defense-in-depth: unrecognized status='custom_unknown' with initial /status 404 -> toggle -> /status 200
  let enabled2 = false;
  const rpc2 = [];
  const svcUnknown = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        rpc2.push(p);
        if (p.action === 'list') {
          return {
            plugins: [{
              name: 'hermes-flux-relay',
              key: 'hermes-flux-relay',
              version: '0.1.12',
              status: 'custom_unknown',
              source: 'git',
            }],
          };
        }
        if (p.action === 'toggle') {
          assert.equal(p.key, 'hermes-flux-relay');
          assert.equal(p.enable, true);
          enabled2 = true;
          return { ok: true, restart_required: false };
        }
        if (p.action === 'check') {
          return {
            check_results: [{
              name: 'hermes-flux-relay',
              class: 'git',
              current: '0.1.12',
              latest: '0.1.12',
              update_available: false,
            }],
          };
        }
        throw new Error(`Unexpected RPC action: ${p.action}`);
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        if (!enabled2) throw new Error('HTTP 404: Plugin not found');
        return { enrolled: false, pluginVersion: '0.1.12' };
      }
      if (req.path === '/api/gateway/restart') {
        assert.fail('must NOT restart gateway when defense-in-depth toggle hot-mounted /status 200');
      }
      return { ok: true, instanceId: 'inst_h2_def', installId: 'install_h2_def' };
    },
    fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
    onStateChange: () => {},
    t,
  });
  svcUnknown.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_h2_def']),
  });
  const res2 = await svcUnknown.startInstall(gw.id);
  assert.equal(res2?.phase, 'done');
  assert.deepEqual(rpc2.map((p) => p.action), ['list', 'toggle', 'check']);
  assert.ok(res2?.technicalLog?.some((l) => l.includes('defense-in-depth toggle enable=true -> /status 200')));
  svcUnknown.dispose();
});

test('toggle uses 12s timeout budget and auto-recovers without manual retry when plugin enabled before timeout', async () => {
  const gw = makeGateway({ id: 'gw_h2_toggle_to', name: 'h2', url: 'https://fn.hermesflux.com:1520' });

  // 1. Exact h2 case: toggle times out after 12s, but config.yaml was written and /status hot-mounts 200
  let enabled1 = false;
  let capturedToggleTimeout = null;
  const svcRecover = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p, timeoutMs) => {
        if (p.action === 'list') {
          return {
            plugins: [{
              name: 'hermes-flux-relay',
              key: 'hermes-flux-relay',
              version: '0.1.12',
              status: enabled1 ? 'enabled' : 'not enabled',
              source: 'git',
            }],
          };
        }
        if (p.action === 'toggle') {
          capturedToggleTimeout = timeoutMs;
          enabled1 = true;
          throw new Error("RPC request 'plugins.manage' with id 47 timed out after 12000ms");
        }
        if (p.action === 'check') {
          return {
            check_results: [{
              name: 'hermes-flux-relay',
              class: 'git',
              current: '0.1.12',
              latest: '0.1.12',
              update_available: false,
            }],
          };
        }
        throw new Error(`Unexpected RPC action: ${p.action}`);
      },
    }),
    restProxy: async (_id, req) => {
      if (req.path === '/api/plugins/hermes-flux-relay/status') {
        if (!enabled1) throw new Error('HTTP 404: Plugin not found');
        return { enrolled: false, pluginVersion: '0.1.12' };
      }
      if (req.path === '/api/gateway/restart') {
        assert.fail('must NOT restart gateway when post-timeout /status hot-mounted 200');
      }
      return { ok: true, instanceId: 'inst_toggle_ok', installId: 'install_toggle_ok' };
    },
    fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
    onStateChange: () => {},
    t,
  });
  svcRecover.bindCloudContext({
    createAutoEnrollBindingCode: async () => ({ ok: true, preAuthKey: 'k', ttlSec: 60 }),
    refreshCloudInstances: async () => {},
    getCloudInstanceIds: () => new Set(['inst_toggle_ok']),
  });
  const r1 = await svcRecover.startInstall(gw.id);
  assert.equal(capturedToggleTimeout, 12_000, 'toggle must use 12s budget instead of 120s');
  assert.equal(r1?.phase, 'done');
  assert.ok(r1?.technicalLog?.some((l) => l.includes('toggle timed out waiting for gateway reload, but plugin is enabled; continuing automatically')));
  svcRecover.dispose();

  // 2. Toggle timeout when plugin is NOT enabled and /status still 404 -> fails cleanly
  const svcStillOff = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') {
          return { plugins: [{ name: 'hermes-flux-relay', key: 'hermes-flux-relay', version: '0.1.12', status: 'not enabled', source: 'git' }] };
        }
        if (p.action === 'toggle') {
          throw new Error("RPC request 'plugins.manage' timed out after 12000ms");
        }
        return {};
      },
    }),
    restProxy: async () => { throw new Error('HTTP 404: Plugin not found'); },
    fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
    onStateChange: () => {},
    t,
  });
  const r2 = await svcStillOff.startInstall(gw.id);
  assert.equal(r2?.phase, 'failed');
  svcStillOff.dispose();

  // 3. Toggle non-timeout error -> fails cleanly without swallowing error
  const svcToggleErr = createGatewayRelayInstallService({
    getGateways: () => [gw],
    getClient: () => ({
      request: async (_m, p) => {
        if (p.action === 'list') {
          return { plugins: [{ name: 'hermes-flux-relay', key: 'hermes-flux-relay', version: '0.1.12', status: 'not enabled', source: 'git' }] };
        }
        if (p.action === 'toggle') {
          throw new Error('Permission denied');
        }
        return {};
      },
    }),
    restProxy: async () => { throw new Error('HTTP 404: Plugin not found'); },
    fetchLatestManifest: async () => ({ version: '0.1.12', tag: 'v0.1.12' }),
    onStateChange: () => {},
    t,
  });
  const r3 = await svcToggleErr.startInstall(gw.id);
  assert.equal(r3?.phase, 'failed');
  assert.ok(r3?.errorMessage?.includes('Permission denied'));
  svcToggleErr.dispose();
});
