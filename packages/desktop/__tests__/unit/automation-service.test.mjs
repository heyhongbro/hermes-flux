/**
 * 定时任务与蓝图看板 Service & Mount Controller 单元测试
 * (packages/desktop/__tests__/unit/automation-service.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { BUILTIN_BLUEPRINTS } from '@hermes-flux/core';
import { createAutomationService } from '../../dist/renderer/services/automationService.mjs';
import {
  createAutomationMountController,
  prefillDesktopAutomationCommand,
} from '../../dist/renderer/services/automationMount.mjs';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createBaseState(overrides = {}) {
  return {
    gatewayUrl: 'http://127.0.0.1:8642',
    gatewayConnected: true,
    activeGatewayId: 'gw_1',
    settingsGatewayId: 'gw_1',
    profileName: 'default',
    profiles: [
      { name: 'default', displayName: 'Default Bot', isDefault: true },
      { name: 'coder', displayName: 'Coder Bot' },
    ],
    activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw_1' },
    isAutomationOpen: false,
    automationTab: 'jobs',
    automationProfileFilter: 'all',
    automationGatewayId: '',
    automationJobsState: { status: 'idle' },
    automationBlueprintsState: { status: 'idle' },
    automationRunStates: {},
    automationPendingJobIds: [],
    automationGatewayRunning: undefined,
    ...overrides,
  };
}

test('loadJobs fans out across multiple profiles, deduplicates, enforces generation fence, and falls back to REST on -32601', async () => {
  const rpcCalls = [];
  const state = createBaseState();
  const deferred1 = createDeferred();
  let callIndex = 0;

  const client = {
    getState: () => 'CONNECTED',
    call: async (method, params) => {
      rpcCalls.push({ method, params });
      callIndex += 1;
      if (callIndex <= 2) return deferred1.promise;
      if (callIndex <= 4) {
        if (params.profile === 'coder') {
          return {
            success: true,
            jobs: [{ job_id: 'j2', name: 'CoderJob', schedule: '0 10 * * *', prompt: 'Code', enabled: true }],
          };
        }
        return {
          success: true,
          jobs: [{ job_id: 'j1', name: 'DefaultJob', schedule: '0 9 * * *', prompt: 'Hi', enabled: true }],
        };
      }
      const err = new Error('Method not found');
      err.code = -32601;
      throw err;
    },
  };

  let restJobsCalled = 0;
  const service = createAutomationService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
    getGatewayClient: () => client,
    getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642' }),
    getHttpProxy: () => async () => {
      restJobsCalled += 1;
      return { jobs: [{ job_id: 'rest-j1', name: 'RestJob', schedule: 'every 15m', prompt: 'Check', enabled: true }] };
    },
  });

  const p1 = service.loadJobs({ force: true });
  const p2 = service.loadJobs({ force: true });
  deferred1.resolve({
    success: true,
    jobs: [{ job_id: 'stale-j1', name: 'Stale', schedule: '* * * * *', prompt: 'Old', enabled: true }],
  });
  await Promise.all([p1, p2]);

  assert.equal(state.automationJobsState.status, 'ready');
  assert.deepEqual(
    state.automationJobsState.data.map((j) => `${j.profile}:${j.jobId}`),
    ['default:j1', 'coder:j2'],
  );
  assert.deepEqual(rpcCalls[0], {
    method: 'cron.manage',
    params: { action: 'list', include_disabled: true, profile: 'default' },
  });
  assert.deepEqual(rpcCalls[1], {
    method: 'cron.manage',
    params: { action: 'list', include_disabled: true, profile: 'coder' },
  });

  await service.loadJobs({ force: true });
  assert.equal(restJobsCalled, 1);
  assert.equal(state.automationJobsState.data[0].jobId, 'rest-j1');
  service.dispose();
});

test('loadJobs single-profile path and pause/resume/remove passthrough target profile', async () => {
  const rpcCalls = [];
  const toasts = [];
  const state = createBaseState();

  const client = {
    getState: () => 'CONNECTED',
    call: async (method, params) => {
      rpcCalls.push({ method, params });
      if (params.action === 'list') {
        return {
          success: true,
          jobs: [{ job_id: 'j_created', name: 'Daily Check', schedule: '0 9 * * 1-5', prompt: 'Do work', enabled: true }],
        };
      }
      return { success: true };
    },
  };

  const service = createAutomationService({
    getState: () => state,
    render: () => {},
    t: (k, params) => (params ? `${k}:${JSON.stringify(params)}` : k),
    showToast: (m) => toasts.push(m),
    describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
    getGatewayClient: () => client,
  });

  const created = await service.createJob({
    name: ' Daily Check ',
    profile: 'coder',
    schedule: '0 9 * * 1-5',
    prompt: 'Do work',
    deliver: 'origin',
    repeat: '5',
    continuity: true,
  });
  assert.equal(created.ok, true);
  assert.deepEqual(rpcCalls[0], {
    method: 'cron.manage',
    params: {
      action: 'add',
      name: 'Daily Check',
      schedule: '0 9 * * 1-5',
      prompt: 'Do work',
      profile: 'coder',
      deliver: 'origin',
      repeat: '5',
      continuity: true,
    },
  });

  const job = { jobId: 'job_abc', name: 'Daily Check', profile: 'coder', schedule: '0 9 * * 1-5', promptPreview: 'Do', promptFull: 'Do work', enabled: true, status: 'active', skill: null, skills: [], model: null, provider: null, deliver: null, repeat: null, continuity: false, workdir: null, nextRunAt: null, lastRunAt: null, lastStatus: null, lastError: null, lastFireError: null, lastDeliveryError: null, pausedAt: null, pausedReason: null, noAgent: false, attachToSession: false };
  await service.togglePauseJob(job);
  const pauseCall = rpcCalls.find((c) => c.params.action === 'pause');
  assert.equal(pauseCall.params.name, 'job_abc');
  assert.equal(pauseCall.params.profile, 'coder');
  assert.equal('job_id' in pauseCall.params, false);

  await service.togglePauseJob({ ...job, enabled: false });
  const resumeCall = rpcCalls.find((c) => c.params.action === 'resume');
  assert.equal(resumeCall.params.name, 'job_abc');
  assert.equal(resumeCall.params.profile, 'coder');

  await service.deleteJob(job);
  const removeCall = rpcCalls.find((c) => c.params.action === 'remove');
  assert.equal(removeCall.params.name, 'job_abc');
  assert.equal(removeCall.params.profile, 'coder');
  assert.equal('job_id' in removeCall.params, false);
  assert.ok(toasts.length >= 4);
  service.dispose();
});

test('loadBlueprints merges gateway blueprints and gracefully falls back to BUILTIN_BLUEPRINTS on 404 or non-404 error', async () => {
  const state = createBaseState();
  let mode = 'merge';

  const service = createAutomationService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
    getGatewayClient: () => ({ getState: () => 'CONNECTED', call: async () => ({ success: true, jobs: [] }) }),
    getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642' }),
    getHttpProxy: () => async () => {
      if (mode === 'merge') {
        return {
          blueprints: [
            { slug: 'custom-gateway-bp', title: 'Gateway Only', category: 'engineering', default_schedule: '0 10 * * *', prompt_template: 'Run {{repo}}', slots: [{ key: 'repo', required: true }] },
          ],
        };
      }
      if (mode === '404') throw new Error('HTTP 404: Not Found');
      throw new Error('HTTP 503: {"detail":"Overloaded"}');
    },
  });

  await service.loadBlueprints({ force: true });
  assert.equal(state.automationBlueprintsState.status, 'ready');
  assert.equal(state.automationBlueprintsState.data.length, BUILTIN_BLUEPRINTS.length + 1);
  assert.equal(state.automationBlueprintsState.warning, undefined);

  // Gateway blueprint with matching builtin slug must override builtin
  const state2 = createBaseState();
  const sOver = createAutomationService({
    getState: () => state2,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => String(e),
    getGatewayClient: () => ({ getState: () => 'CONNECTED', call: async () => ({}) }),
    getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642' }),
    getHttpProxy: () => async () => ({
      blueprints: [{ slug: 'morning-brief', title: 'GW Brief Override', default_schedule: '0 7 * * *', prompt_template: 'Custom' }],
    }),
  });
  await sOver.loadBlueprints({ force: true });
  assert.equal(state2.automationBlueprintsState.data[0].origin, 'gateway');
  assert.equal(state2.automationBlueprintsState.data[0].title, 'GW Brief Override');
  await sOver.loadBlueprints(); // early return when already ready without force
  sOver.dispose();

  mode = '404';
  await service.loadBlueprints({ force: true });
  assert.equal(state.automationBlueprintsState.status, 'ready');
  assert.equal(state.automationBlueprintsState.data.length, BUILTIN_BLUEPRINTS.length);
  assert.equal(state.automationBlueprintsState.warning, undefined);

  mode = '503';
  await service.loadBlueprints({ force: true });
  assert.equal(state.automationBlueprintsState.status, 'ready');
  assert.equal(state.automationBlueprintsState.data.length, BUILTIN_BLUEPRINTS.length);
  assert.equal(state.automationBlueprintsState.warning, 'Overloaded');
  service.dispose();
});

test('runJobNow polls cron.status to completion, cancelJobRun issues cron.cancel, and handleCronChanged debounces', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rpcCalls = [];
    const state = createBaseState();
    let statusPolls = 0;

    const client = {
      getState: () => 'CONNECTED',
      call: async (method, params) => {
        rpcCalls.push({ method, params });
        if (method === 'cron.submit') {
          return { session_id: 'sess_1', admission_id: 'adm_1' };
        }
        if (method === 'cron.status') {
          statusPolls += 1;
          return statusPolls === 1
            ? { status: 'running', result: null }
            : { status: 'completed', result: ['ok'] };
        }
        if (method === 'cron.cancel') {
          return { ok: true };
        }
        if (method === 'cron.manage') {
          return { success: true, jobs: [] };
        }
        return {};
      },
    };

    const service = createAutomationService({
      getState: () => state,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
      getGatewayClient: () => client,
      debounceMs: 50,
      pollIntervalMs: 100,
      maxStatusPolls: 5,
    });

    const job = { jobId: 'j_run', name: 'Runner', profile: 'default', schedule: 'every 15m', promptPreview: 'Go', promptFull: 'Go', enabled: true, status: 'active', skill: null, skills: [], model: null, provider: null, deliver: null, repeat: null, continuity: false, workdir: null, nextRunAt: null, lastRunAt: null, lastStatus: null, lastError: null, lastFireError: null, lastDeliveryError: null, pausedAt: null, pausedReason: null, noAgent: false, attachToSession: false };
    const runRes = await service.runJobNow(job);
    assert.equal(runRes.ok, true);
    assert.equal(state.automationRunStates.j_run.phase, 'queued');

    t.mock.timers.tick(100);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(state.automationRunStates.j_run.phase, 'running');

    t.mock.timers.tick(100);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(state.automationRunStates.j_run.phase, 'completed');

    state.automationRunStates.j_run = {
      jobId: 'j_run',
      phase: 'queued',
      requestId: 'req_2',
      sessionId: 'sess_2',
      admissionId: 'adm_2',
      startedAtMs: 1,
      updatedAtMs: 1,
    };
    const cancelRes = await service.cancelJobRun(job);
    assert.equal(cancelRes.ok, true);
    assert.equal(state.automationRunStates.j_run.phase, 'cancelled');

    const beforeLists = rpcCalls.filter((c) => c.method === 'cron.manage').length;
    service.handleCronChanged('other_gw');
    t.mock.timers.tick(60);
    await Promise.resolve();
    assert.equal(rpcCalls.filter((c) => c.method === 'cron.manage').length, beforeLists);

    service.handleCronChanged('gw_1');
    service.handleCronChanged('gw_1');
    t.mock.timers.tick(60);
    await Promise.resolve();
    await Promise.resolve();
    // 2 profiles in state (default + coder) -> 2 profile-scoped list RPC calls
    assert.equal(rpcCalls.filter((c) => c.method === 'cron.manage').length, beforeLists + 2);

    service.dispose();
  } finally {
    t.mock.timers.reset();
  }
});

test('automationMount deduplicates host updates and routes prefill commands cleanly', async () => {
  const state = createBaseState({ isAutomationOpen: true });
  const toasts = [];
  const desktopPrefills = [];
  const mobilePrefills = [];
  let mobileMode = false;
  let updates = 0;

  const hostEl = { id: 'react-automation-host' };
  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === 'react-automation-host' ? hostEl : null),
  };

  try {
    const service = createAutomationService({
      getState: () => state,
      render: () => {},
      t: (k) => k,
      showToast: (m) => toasts.push(m),
      describeRpcError: (e) => String(e),
      getGatewayClient: () => null,
    });

    const mount = createAutomationMountController({
      getState: () => state,
      service,
      t: (k) => k,
      showToast: (m) => toasts.push(m),
      render: () => {},
      resolveAgentAvatar: (n) => `/avatars/${n}.png`,
      getGatewayItems: () => [{ id: 'gw_1', name: 'Primary', url: 'http://127.0.0.1:8642', status: 'connected', enabled: true }],
      onOpenGatewaySettings: () => {},
      isMobileViewport: () => mobileMode,
      onPrefillDesktopChat: (cmd, profile) => desktopPrefills.push({ cmd, profile }),
      onPrefillMobileChat: (cmd, profile) => mobilePrefills.push({ cmd, profile }),
      mountDashboard: () => () => {
        updates += 1;
      },
    });

    mount.syncDesktopHost();
    mount.syncDesktopHost();
    assert.equal(updates, 0);

    state.automationTab = 'blueprints';
    mount.syncDesktopHost();
    assert.equal(updates, 1);

    const actions = mount.getActions();
    actions.onPrefillChatCommand('/blueprint daily_brief', 'coder');
    assert.deepEqual(desktopPrefills, [{ cmd: '/blueprint daily_brief', profile: 'coder' }]);

    mobileMode = true;
    actions.onPrefillChatCommand('/blueprint pr_triage', 'default');
    assert.deepEqual(mobilePrefills, [{ cmd: '/blueprint pr_triage', profile: 'default' }]);

    const fakeInput = {
      value: '',
      focused: false,
      dispatched: 0,
      dispatchEvent: () => { fakeInput.dispatched += 1; },
      focus: () => { fakeInput.focused = true; },
    };
    globalThis.document = {
      getElementById: (id) => (id === 'dock-prompt-input' ? fakeInput : null),
    };
    await prefillDesktopAutomationCommand({
      command: '/blueprint weekly_digest',
      targetProfile: 'coder',
      getState: () => state,
      closeDashboard: () => { state.isAutomationOpen = false; },
      openBotChat: async (p) => { state.activeFocus = { type: 'bot', botName: p, gatewayId: 'gw_1' }; },
      showToast: (m) => toasts.push(m),
      prefillMessage: 'Prefilled',
    });
    assert.equal(state.isAutomationOpen, false);
    assert.equal(state.activeFocus.botName, 'coder');
    assert.equal(fakeInput.value, '/blueprint weekly_digest');
    assert.equal(fakeInput.focused, true);

    mount.dispose();
    service.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('automationService covers offline, tool failure, REST run fallback, poll error, and navigation state methods', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // Disconnected / missing client transitions & offline guard returns
    const offState = createBaseState({ gatewayConnected: false, automationJobsState: { status: 'ready', data: [] } });
    const offToasts = [];
    let gwClient = { getState: () => 'DISCONNECTED', call: async () => ({}) };
    const offSvc = createAutomationService({
      getState: () => offState,
      render: () => {},
      t: (k) => k,
      showToast: (m) => offToasts.push(m),
      describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
      getGatewayClient: () => gwClient,
    });
    await offSvc.loadJobs({ force: true });
    assert.equal(offState.automationJobsState.status, 'idle');
    gwClient = null;
    await offSvc.loadBlueprints({ force: true });
    assert.equal(offState.automationBlueprintsState.status, 'ready');
    const dummyJob = { jobId: 'j_off', name: 'Off', profile: 'default', schedule: '0 * * * *', promptPreview: '', promptFull: '', enabled: true, status: 'active', skill: null, skills: [], model: null, provider: null, deliver: null, repeat: null, continuity: false, workdir: null, nextRunAt: null, lastRunAt: null, lastStatus: null, lastError: null, lastFireError: null, lastDeliveryError: null, pausedAt: null, pausedReason: null, noAgent: false, attachToSession: false };
    assert.equal((await offSvc.createJob({ name: 'x', profile: 'default', schedule: '0 * * * *', prompt: 'y' })).ok, false);
    assert.equal((await offSvc.togglePauseJob(dummyJob)).ok, false);
    assert.equal((await offSvc.deleteJob(dummyJob)).ok, false);
    assert.equal((await offSvc.runJobNow(dummyJob)).ok, false);
    assert.equal((await offSvc.cancelJobRun(dummyJob)).ok, false);
    offSvc.dispose();

    // Tool-level failures & RPC failures & REST runJob fallback
    const failState = createBaseState();
    let rpcMode = 'tool_fail';
    let restMode = 'jobs_ok';
    const failClient = {
      getState: () => 'CONNECTED',
      call: async (method) => {
        if (rpcMode === 'tool_fail') return { success: false, error: 'tool rejected' };
        if (rpcMode === 'rpc_err') throw new Error('network dropped');
        if (rpcMode === '404_fallback') {
          const e = new Error('Method not found');
          e.code = -32601;
          throw e;
        }
        if (method === 'cron.submit') return { session_id: 's_x', admission_id: 'a_x' };
        if (method === 'cron.status') {
          if (rpcMode === 'poll_missing') return { status: 'missing', result: null, message: 'lost' };
          throw new Error('poll transient');
        }
        if (method === 'cron.cancel') return { ok: false };
        return { success: true };
      },
    };
    const svc = createAutomationService({
      getState: () => failState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
      getGatewayClient: () => failClient,
      getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642', ticket: 'tk' }),
      getHttpProxy: () => async ({ path }) => {
        if (path.endsWith('/trigger')) {
          if (restMode === 'run_404') throw new Error('HTTP 404: Not Found');
          return { ok: true };
        }
        if (path === '/api/cron/jobs') return { jobs: [{ job_id: 'r1', name: 'REST Job', schedule: '0 9 * * *', enabled: true }], running: true };
        return { blueprints: [] };
      },
      pollIntervalMs: 25,
      maxStatusPolls: 2,
    });

    await svc.loadJobs({ force: true });
    assert.equal(failState.automationJobsState.status, 'error');
    assert.equal((await svc.createJob({ name: 'a', profile: 'default', schedule: '0 * * * *', prompt: 'b' })).ok, false);
    assert.equal((await svc.togglePauseJob(dummyJob)).ok, false);
    assert.equal((await svc.deleteJob(dummyJob)).ok, false);

    rpcMode = '404_fallback';
    assert.equal((await svc.runJobNow(dummyJob)).ok, true);
    restMode = 'run_404';
    assert.equal((await svc.runJobNow(dummyJob)).ok, false);

    // Poll missing terminal & poll transient error & cancel ok:false
    rpcMode = 'poll_missing';
    await svc.runJobNow(dummyJob);
    t.mock.timers.tick(30);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(failState.automationRunStates.j_off.phase, 'failed');

    failState.automationRunStates.j_off = { jobId: 'j_off', phase: 'running', requestId: 'r', sessionId: 's', admissionId: 'a', startedAtMs: 1, updatedAtMs: 1 };
    assert.equal((await svc.cancelJobRun(dummyJob)).ok, false);

    // openDashboard / selectTab / selectProfileFilter / selectGateway / closeDashboard
    svc.openDashboard({ tab: 'blueprints', profileFilter: 'coder', gatewayId: 'gw_2' });
    assert.equal(failState.isAutomationOpen, true);
    assert.equal(failState.automationTab, 'blueprints');
    assert.equal(failState.automationProfileFilter, 'coder');
    assert.equal(failState.automationGatewayId, 'gw_2');
    svc.selectTab('jobs');
    svc.selectProfileFilter('');
    assert.equal(failState.automationProfileFilter, 'all');
    svc.selectGateway('gw_2'); // unchanged early return
    svc.selectGateway('gw_3');
    assert.equal(failState.automationGatewayId, 'gw_3');
    svc.closeDashboard();
    assert.equal(failState.isAutomationOpen, false);
    svc.closeDashboard(); // already closed

    // Mount controller full callbacks & fallback branches
    const emptyState = createBaseState({ profiles: [], isAutomationOpen: true });
    const clipErr = { writeText: async () => { throw new Error('denied'); } };
    const prevNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: clipErr }, configurable: true });
    try {
      const mount = createAutomationMountController({
        getState: () => emptyState,
        service: svc,
        t: (k) => k,
        showToast: () => {},
        render: () => {},
        resolveAgentAvatar: () => '/a.png',
        onOpenGatewaySettings: () => {},
        onSelectGateway: () => {},
        onConnectGateway: async () => {},
        onToggleGatewayEnabled: async () => {},
      });
      const snap = mount.buildSnapshot();
      assert.equal(snap.profiles[0].id, 'default');
      const acts = mount.getActions();
      assert.equal(await acts.onCopyText('abc'), false);
      acts.onSelectTab('blueprints');
      acts.onSelectProfileFilter('coder');
      acts.onSelectGateway('gw_1');
      acts.onOpenGatewaySettings();
      acts.onRefresh();
      acts.onNotify('msg');
      await acts.onCreateJob({ name: 'c', profile: 'default', schedule: '0 * * * *', prompt: 'p' });
      await acts.onTogglePauseJob(dummyJob);
      await acts.onDeleteJob(dummyJob);
      await acts.onRunJobNow(dummyJob);
      await acts.onCancelJobRun(dummyJob);
      acts.onClose();
      mount.dispose();
    } finally {
      Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
    }
    svc.dispose();
  } finally {
    t.mock.timers.reset();
  }
});

test('automationService extra branches: REST-only client, non-getState client, phase mappers, error fallbacks, and randomUUID fallback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const prevCrypto = globalThis.crypto;
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
  try {
    // 1. REST-only mode (client is null, restTarget + httpProxy provided)
    const restState = createBaseState({ activeGatewayId: '', settingsGatewayId: '', automationGatewayId: '' });
    const restSvc = createAutomationService({
      getState: () => restState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
      getGatewayClient: () => null,
      getClientForGateway: () => null,
      getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642' }),
      getHttpProxy: () => async ({ path }) => {
        if (path === '/api/cron/jobs') return { jobs: [{ job_id: 'r1', name: 'REST', schedule: '0 9 * * *', enabled: true }], running: true };
        return { ok: true };
      },
    });
    await restSvc.loadJobs();
    assert.equal(restState.automationJobsState.status, 'ready');
    assert.equal(restState.automationGatewayRunning, true);
    await restSvc.loadJobs(); // skip because ready && !force

    // REST-only returning empty jobs without running property
    const emptyRestSvc = createAutomationService({
      getState: () => createBaseState({ activeGatewayId: '', settingsGatewayId: '', automationGatewayId: '' }),
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => null,
      getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642' }),
      getHttpProxy: () => async () => ({ jobs: [] }),
    });
    await emptyRestSvc.loadJobs({ force: true });
    emptyRestSvc.openDashboard();
    emptyRestSvc.dispose();

    const rJob = restState.automationJobsState.data[0];
    assert.equal((await restSvc.runJobNow(rJob)).ok, true);
    await restSvc.selectTab('blueprints');
    await restSvc.selectTab('jobs');
    restSvc.dispose();

    // 2. Client without getState, empty-error tool_fail, string -32601, silent loadJobs failure keeping ready, all status phases, cancel throw
    const phases = ['done', 'rejected', 'canceled', 'accepted', 'custom_other'];
    let phaseIdx = 0;
    let mode = 'empty_tool_fail';
    const st = createBaseState({
      automationJobsState: { status: 'ready', data: [{ jobId: 'k1', name: 'K1', profile: 'default', schedule: '0 * * * *', promptPreview: '', promptFull: '', enabled: true, status: 'active', skill: null, skills: [], model: null, provider: null, deliver: null, repeat: null, continuity: false, workdir: null, nextRunAt: null, lastRunAt: null, lastStatus: null, lastError: null, lastFireError: null, lastDeliveryError: null, pausedAt: null, pausedReason: null, noAgent: false, attachToSession: false }] },
    });
    const client = {
      call: async (method) => {
        if (mode === 'empty_tool_fail') return { success: false, error: '   ' };
        if (mode === 'string_32601') throw 'RPC -32601 error';
        if (mode === 'rpc_err') throw new Error('boom');
        if (method === 'cron.submit') {
          return mode === 'no_ids' ? {} : { session_id: 's1', admission_id: 'a1' };
        }
        if (method === 'cron.status') {
          const p = phases[phaseIdx++] ?? 'queued';
          return { status: p, result: null };
        }
        if (method === 'cron.cancel') throw new Error('cancel denied');
        return { success: true, jobs: [] };
      },
    };
    const svc2 = createAutomationService({
      getState: () => st,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
      getGatewayClient: () => client,
      debounceMs: 20,
      pollIntervalMs: 10,
      maxStatusPolls: 3,
    });

    await svc2.loadJobs({ force: true, silent: true }); // keeps ready when silent error
    assert.equal(st.automationJobsState.status, 'ready');
    mode = 'rpc_err';
    await svc2.loadJobs({ force: true });
    assert.equal(st.automationJobsState.status, 'error');
    const dummy = { jobId: 'j1', name: 'J', profile: 'default', schedule: '0 * * * *', promptPreview: '', promptFull: '', enabled: false, status: 'paused', skill: null, skills: [], model: null, provider: null, deliver: null, repeat: null, continuity: false, workdir: null, nextRunAt: null, lastRunAt: null, lastStatus: null, lastError: null, lastFireError: null, lastDeliveryError: null, pausedAt: null, pausedReason: null, noAgent: false, attachToSession: false };
    assert.equal((await svc2.createJob({ name: 'a', profile: 'default', schedule: '0 * * * *', prompt: 'b' })).ok, false);
    assert.equal((await svc2.togglePauseJob(dummy)).ok, false);
    assert.equal((await svc2.deleteJob(dummy)).ok, false);
    assert.equal((await svc2.runJobNow(dummy)).ok, false);
    mode = 'string_32601';
    assert.equal((await svc2.runJobNow(dummy)).ok, false);

    // Poll phases: 'done' -> completed, 'error' -> failed, 'cancelled' -> cancelled, 'accepted'/'custom' -> queued up to maxStatusPolls
    mode = 'no_ids';
    await svc2.runJobNow(dummy);
    mode = 'poll_phases';
    for (let i = 0; i < phases.length; i += 1) {
      await svc2.runJobNow(dummy);
      t.mock.timers.tick(15);
      await Promise.resolve();
      await Promise.resolve();
    }
    st.automationRunStates.j1 = { jobId: 'j1', phase: 'queued', requestId: 'r', sessionId: 's', admissionId: 'a', startedAtMs: 1, updatedAtMs: 1 };
    assert.equal((await svc2.cancelJobRun(dummy)).ok, false);
    await svc2.ensureLoaded();
    svc2.handleCronChanged(); // no gatewayId -> matches any
    svc2.handleCronChanged('gw_1');
    svc2.dispose();
    svc2.handleCronChanged('gw_1'); // ignored after dispose
    await svc2.loadJobs({ force: true }); // ignored after dispose
    await svc2.loadBlueprints({ force: true }); // ignored after dispose
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: prevCrypto, configurable: true });
    t.mock.timers.reset();
  }
});

test('mobileShellCoordinator automationBridge and extra automationMount host/prefill branches', async () => {
  const { createMobileShellCoordinator } = await import('../../dist/renderer/mobile/mobileShellCoordinator.mjs');

  const prevDoc = globalThis.document;
  const prevEvt = globalThis.Event;
  globalThis.document = { getElementById: () => null };
  globalThis.Event = undefined;
  try {
    const st = createBaseState({ activeGatewayId: 'gw_1', settingsGatewayId: '', automationGatewayId: '', activeFocus: { type: 'session', sessionId: 's1' } });
    const svc = createAutomationService({
      getState: () => st,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => null,
    });
    const host1 = { id: 'react-automation-host' };
    const host2 = { id: 'react-automation-host' };
    let activeHost = host1;
    globalThis.document = { getElementById: (id) => (id === 'react-automation-host' ? activeHost : null) };
    const mount = createAutomationMountController({
      getState: () => st,
      service: svc,
      t: (k) => k,
      showToast: () => {},
      render: () => {},
      resolveAgentAvatar: () => '/a.png',
      onOpenGatewaySettings: () => {},
      mountDashboard: () => () => {},
    });
    st.isAutomationOpen = true;
    mount.syncDesktopHost();
    activeHost = host2;
    mount.syncDesktopHost(); // remount on replaced host element
    mount.getActions().onPrefillChatCommand('/cmd'); // without isMobileViewport

    await prefillDesktopAutomationCommand({
      command: '/bp',
      targetProfile: 'coder',
      getState: () => st,
      closeDashboard: () => {},
      openBotChat: async () => {},
      showToast: () => {},
      prefillMessage: 'ok',
    });

    let loaded = 0;
    let filtered = '';
    const mobState = {
      platform: 'android',
      appVersion: '0.1.0',
      theme: 'obsidian-gold',
      lang: 'zh',
      gatewayConnected: true,
      gatewayConnecting: false,
      profileName: 'default',
      sessionSearchQuery: '',
      isSettingsOpen: false,
      settingsSection: 'gateway',
      activeFocus: { type: 'session', sessionId: 's1' },
      activeSessionId: 's1',
      isStreaming: false,
      messages: [],
      selectedModel: 'm',
      availableModels: ['m'],
      modelDetails: [],
      attachments: [],
      dockNotice: '',
      artifacts: [],
      gitDiffs: [],
      openFiles: [],
      activeFilePath: '',
      fileTreeState: { status: 'idle' },
      fileTreeExpandedPaths: [],
      fileTreeFilterQuery: '',
      memories: [],
      learningState: { status: 'idle' },
      learningDetail: { status: 'idle' },
      groupRooms: [],
      profiles: [{ name: 'default', displayName: 'Default', isDefault: true }],
      sessions: [],
      sideAgentCapsules: [],
      settingsMcp: { status: 'ready', data: [] },
      settingsSkills: { status: 'ready', data: [] },
      profilesPhase: 'ready',
      sessionsPhase: 'ready',
    };
    const coord = createMobileShellCoordinator({
      getState: () => mobState,
      render: () => {},
      leftRailController: { decorateRailProfiles: () => mobState.profiles, decorateRailGroups: () => [], decorateRailSessions: () => [] },
      resolveAgentAvatar: () => '/a.png',
      selectSession: async () => {},
      openBotChat: async () => {},
      openGroupRoom: async () => {},
      createNewSession: async () => 's',
      renameSession: async () => {},
      pinSession: async () => {},
      archiveSession: async () => {},
      deleteSession: async () => {},
      createGroupRoom: async () => null,
      confirmGroupRename: async () => {},
      disbandGroupRoom: async () => {},
      fetchGroupRooms: async () => {},
      routeSend: async () => {},
      sendGroupMessage: async () => {},
      interruptTurn: async () => {},
      switchModel: async () => {},
      getSettingsSnapshot: () => ({ gateway: { url: 'http://gw', username: 'u', status: 'connected' } }),
      createSettingsActions: () => ({ onClose() {} }),
      ensureSettingsSectionData: () => {},
      copyText: async () => true,
      getSystemPrefersDark: () => false,
      now: () => 1000,
      automationBridge: {
        getSnapshot: mount.buildSnapshot,
        getActions: mount.getActions,
        ensureLoaded: () => { loaded += 1; },
        setProfileFilter: (p) => { filtered = p; },
      },
    });
    const mSnap = coord.buildSnapshot();
    assert.ok(mSnap.automationSnapshot);
    const mActs = coord.getActions();
    mActs.onSelectHomeTab('automation');
    mActs.onSelectHomeTab('bots');
    mActs.onOpenBotAutomation('coder');
    assert.equal(loaded, 2);
    assert.equal(filtered, 'coder');
    coord.dispose();
    mount.dispose();
    svc.dispose();
  } finally {
    globalThis.document = prevDoc;
    globalThis.Event = prevEvt;
  }
});

test('automationMount covers loading/error/missing-host/missing-clipboard branches and controller automation wiring', async () => {
  const { createLeftRailController } = await import('../../dist/renderer/events/leftRailController.mjs');
  const { createDropdownKeybindController } = await import('../../dist/renderer/dropdownKeybindController.mjs');

  const prevDoc = globalThis.document;
  const prevNav = globalThis.navigator;
  globalThis.document = { getElementById: () => null };
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });

  try {
    const st = createBaseState({
      isAutomationOpen: true,
      automationJobsState: { status: 'loading' },
      automationBlueprintsState: { status: 'loading' },
      automationRunStates: { j1: { jobId: 'j1', phase: 'running', requestId: 'r', startedAtMs: 1, updatedAtMs: 2 } },
    });
    const svc = createAutomationService({
      getState: () => st,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => null,
    });

    let mountUpdates = 0;
    const mount = createAutomationMountController({
      getState: () => st,
      service: svc,
      t: (k) => k,
      showToast: () => {},
      render: () => {},
      resolveAgentAvatar: () => '/a.png',
      getGatewayItems: () => [{ id: 'gw_1', name: 'P', url: 'u', status: 'offline', enabled: false }],
      onOpenGatewaySettings: () => {},
      mountDashboard: () => () => { mountUpdates += 1; },
    });

    mount.syncDesktopHost(); // missing host
    const hostA = { id: 'react-automation-host' };
    globalThis.document = { getElementById: (id) => (id === 'react-automation-host' ? hostA : null) };
    st.isAutomationOpen = false;
    mount.syncDesktopHost(); // closed & not yet mounted -> early return
    st.isAutomationOpen = true;
    mount.syncDesktopHost(); // initial mount
    st.automationJobsState = { status: 'error', message: 'fail' };
    mount.syncDesktopHost(); // error fingerprint
    assert.equal(mountUpdates, 1);

    assert.equal(await mount.getActions().onCopyText('x'), false);
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async () => {} } }, configurable: true });
    assert.equal(await mount.getActions().onCopyText('x'), true);

    await prefillDesktopAutomationCommand({
      command: '/cmd',
      targetProfile: 'default',
      getState: () => st,
      closeDashboard: () => {},
      openBotChat: () => {},
      showToast: () => {},
      prefillMessage: 'done',
    });

    // LeftRailController keeps pure navigation snapshot without automation hooks
    const lrState = {
      sessions: [{ id: 's1', title: 'S1', updatedAt: 100 }],
      groupRooms: [{ roomId: 'r1', name: 'G1', memberCount: 2 }],
      profiles: [{ name: 'default', displayName: 'Default' }],
      projects: [],
      orgFolders: [],
      orgAssignments: {},
      orgDoneRooms: {},
      orgContainerCollapsed: { done: true },
      orgPrefs: { hiddenProjectIds: [], showDoneSection: true, showGatewayBadge: false, showRowSubtitle: false },
      activeSessionId: 's1',
      activeFocus: { type: 'session', sessionId: 's1' },
      profileName: 'default',
      sessionSearchQuery: '',
      isBotsGroupExpanded: true,
      isSessionsGroupExpanded: true,
      isGroupsGroupExpanded: true,
      leftRailCollapsed: false,
      profilesPhase: 'ready',
      sessionsPhase: 'ready',
    };
    const lrCtrl = createLeftRailController({
      getState: () => lrState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => null,
      groupRoomStore: { renameRoom: async () => {} },
      cancelColdStartFocus: () => {},
      selectSession: () => {},
      openBotChat: () => {},
      openGroupRoom: () => {},
      fetchProjects: () => {},
      fetchGroupRooms: () => {},
      beginLeftRailResize: () => {},
      getActivityVariant: () => 'halo',
      activeRunningSessionIds: new Set(),
      unreadSessionIds: new Set(),
      getActiveStreamingStoredSessionId: () => null,
      activeRunningGroupRoomIds: new Set(),
      unreadGroupRoomIds: new Set(),
      activeRunningBotNames: new Set(),
      unreadBotNames: new Set(),
      resolveAgentAvatar: () => '/a.png',
      activityTransitionTracker: { resolveTransition: (_s, _i, stateVal) => ({ state: stateVal, transition: 'none' }) },
    });
    const lrSnap1 = lrCtrl.getLeftRailSnapshot();
    assert.equal('automationActive' in lrSnap1, false);
    const lrActs = lrCtrl.createLeftRailActions();
    lrActs.onSelectSession('s1');
    lrActs.onSelectBot('default');
    lrActs.onSelectGroup('r1');

    // Right-pod open/close/fullscreen callbacks on automationService
    let podOpens = 0;
    let podCloses = 0;
    let podFsToggles = 0;
    const podState = createBaseState({ profiles: [{ name: 'default', displayName: 'Default' }] });
    const podSvc = createAutomationService({
      getState: () => podState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => null,
      onOpenDesktopRightPod: () => { podOpens += 1; },
      onCloseDesktopRightPod: () => { podCloses += 1; },
      onToggleDesktopFullscreen: () => { podFsToggles += 1; },
    });
    podSvc.openDashboard({ tab: 'blueprints', profileFilter: 'default' });
    podSvc.toggleFullscreen();
    podSvc.closeDashboard();
    assert.equal(podOpens, 1);
    assert.equal(podFsToggles, 1);
    assert.equal(podCloses, 1);
    assert.equal(podState.isAutomationOpen, false);
    podSvc.dispose();

    // DropdownKeybindController Escape closing isAutomationOpen (with & without callback)
    const kbState = { isSettingsOpen: false, isAutomationOpen: true, modelMenuOpen: false };
    let cbClosed = 0;
    const listeners = {};
    const fakeTarget = { addEventListener: (ev, fn) => { listeners[ev] = fn; }, removeEventListener: () => {} };
    const kbWithCb = createDropdownKeybindController({
      getState: () => kbState,
      render: () => {},
      switchModel: async () => {},
      switchReasoning: async () => {},
      modalInteractionController: { handleGlobalEscape: () => false, handleGlobalEnter: () => false, closeContextMenuIfClickedOutside: () => {} },
      ensureSettingsSectionData: () => {},
      requestSettingsExit: () => {},
      getLastInputDockSnapshot: () => null,
      setLastInputDockSnapshot: () => {},
      onCloseAutomation: () => { cbClosed += 1; },
    });
    kbWithCb.setupGlobalKeybinds(fakeTarget);
    listeners.keydown({ key: 'Escape', defaultPrevented: false, metaKey: false, ctrlKey: false });
    assert.equal(cbClosed, 1);
    kbWithCb.dispose();

    const kbNoCb = createDropdownKeybindController({
      getState: () => kbState,
      render: () => {},
      switchModel: async () => {},
      switchReasoning: async () => {},
      modalInteractionController: { handleGlobalEscape: () => false, handleGlobalEnter: () => false, closeContextMenuIfClickedOutside: () => {} },
      ensureSettingsSectionData: () => {},
      requestSettingsExit: () => {},
      getLastInputDockSnapshot: () => null,
      setLastInputDockSnapshot: () => {},
    });
    kbNoCb.setupGlobalKeybinds(fakeTarget);
    listeners.keydown({ key: 'Escape', defaultPrevented: false, metaKey: false, ctrlKey: false });
    assert.equal(kbState.isAutomationOpen, false);
    kbNoCb.dispose();

    mount.dispose();
    svc.dispose();
  } finally {
    globalThis.document = prevDoc;
    Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
  }
});

test('automationService covers single-profile fallback, partial/all failure in multi-profile fanout, and gatewayRunning=false propagation', async () => {
  // 1. Empty profiles falls back to state.profileName ('custom-default') + gatewayRunning=false
  const singleState = createBaseState({ profiles: [], profileName: 'custom-default' });
  const singleCalls = [];
  const singleSvc = createAutomationService({
    getState: () => singleState,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => String(e),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async (_m, params) => {
        singleCalls.push(params);
        return {
          success: true,
          gateway_running: false,
          jobs: [{ job_id: 's1', name: 'Single', schedule: '0 8 * * *', enabled: true }],
        };
      },
    }),
  });
  await singleSvc.loadJobs({ force: true });
  assert.equal(singleCalls[0].profile, 'custom-default');
  assert.equal(singleState.automationGatewayRunning, false);
  assert.equal(singleState.automationJobsState.data[0].profile, 'custom-default');
  singleSvc.dispose();

  // 2. Multi-profile partial failure still merges fulfilled profiles and sets gatewayRunning=false if any false
  const partialState = createBaseState({
    profiles: [
      { name: 'default', displayName: 'Default', gatewayId: 'gw_1' },
      { name: 'ops', displayName: 'Ops', gatewayId: 'gw_1' },
      { name: 'remote-only', displayName: 'Remote', gatewayId: 'gw_other' },
    ],
  });
  const partialSvc = createAutomationService({
    getState: () => partialState,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async (_m, params) => {
        if (params.profile === 'ops') {
          return { success: false, error: 'ops timeout' };
        }
        return {
          success: true,
          gateway_running: false,
          jobs: [{ job_id: 'j-ok', name: 'OK', schedule: 'every 10m', enabled: true }],
        };
      },
    }),
  });
  await partialSvc.loadJobs({ force: true });
  assert.equal(partialState.automationJobsState.status, 'ready');
  assert.equal(partialState.automationJobsState.data.length, 1);
  assert.equal(partialState.automationGatewayRunning, false);
  partialSvc.dispose();

  // 3. Multi-profile all non-32601 failures -> transitions jobsState to error
  const failState = createBaseState();
  const failSvc = createAutomationService({
    getState: () => failState,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async () => {
        throw new Error('500 internal error');
      },
    }),
  });
  await failSvc.loadJobs({ force: true });
  assert.equal(failState.automationJobsState.status, 'error');
  assert.match(failState.automationJobsState.message, /500 internal error/);
  failSvc.dispose();
});

test('inspectorDomHelper and fileViewerService synchronize right-rail automation tab and badge cleanly', async () => {
  const { syncInspectorRailChrome, syncInspectorFilesHost, buildInspectorProps } = await import('../../dist/renderer/inspectorDomHelper.mjs');
  const { createFileViewerService } = await import('../../dist/renderer/services/fileViewerService.mjs');

  const makeBtn = (tab) => {
    const classes = new Set();
    const attrs = new Map([['data-tab', tab]]);
    const appended = [];
    const btn = {
      dataset: { tab },
      getAttribute: (k) => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, v),
      classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
      querySelector: () => (appended[0] ?? null),
      appendChild: (el) => { appended.push(el); },
      _classes: classes,
      _attrs: attrs,
      _appended: appended,
    };
    return btn;
  };

  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => {
      const elAttrs = new Map();
      let removed = false;
      return {
        className: '',
        textContent: '',
        setAttribute: (k, v) => elAttrs.set(k, v),
        getAttribute: (k) => elAttrs.get(k) ?? null,
        remove: () => { removed = true; },
        get removed() { return removed; },
      };
    },
  };
  try {
    const podAttrs = new Map();
    const podEl = { setAttribute: (k, v) => podAttrs.set(k, v) };
    const filesHost = { innerHTML: 'stale', childElementCount: 1 };
    const prevBtn = makeBtn('preview');
    const artBtn = makeBtn('artifacts');
    const autoBtn = makeBtn('automation');
    const fakeRoot = {
      querySelector: (sel) => (sel === '#flux-inspector-pod' ? podEl : sel === '#flux-inspector-files-host' ? filesHost : null),
      querySelectorAll: (sel) => (sel === '#flux-inspector-rail .vertical-tab-item' ? [prevBtn, artBtn, autoBtn] : []),
    };

    const st = createBaseState({
      inspectorCollapsed: false,
      rightPodMode: { kind: 'files' },
      activeInspectorTab: 'automation',
      automationJobsState: { status: 'ready', data: [{ enabled: true }, { enabled: false }] },
    });
    const builtProps = buildInspectorProps(st, false);
    assert.equal(builtProps.automationActiveCount, 1);

    syncInspectorRailChrome(fakeRoot, st, 'files', 0);
    assert.equal(podAttrs.get('data-inspector-tab'), 'automation');
    assert.equal(autoBtn._classes.has('active-tab'), true);
    assert.equal(prevBtn._classes.has('active-tab'), false);
    assert.equal(artBtn._classes.has('active-tab'), false);
    assert.equal(autoBtn._appended[0].textContent, '1');
    assert.equal(syncInspectorFilesHost(fakeRoot, st, 'files', 'cached'), null);
    assert.equal(filesHost.innerHTML, '');

    // Clear badge when active count drops to 0 and switch active tab to artifacts
    st.activeInspectorTab = 'artifacts';
    st.automationJobsState = { status: 'ready', data: [] };
    syncInspectorRailChrome(fakeRoot, st, 'files', 2);
    assert.equal(artBtn._classes.has('active-tab'), true);
    assert.equal(autoBtn._classes.has('active-tab'), false);
    assert.equal(autoBtn._appended[0].removed, true);
  } finally {
    globalThis.document = prevDoc;
  }

  let opened = 0;
  let closed = 0;
  const fvState = createBaseState({
    rightPodMode: { kind: 'status' },
    inspectorCollapsed: false,
    activeInspectorTab: 'preview',
    openFiles: [],
    artifacts: [],
  });
  const fvSvc = createFileViewerService({
    getState: () => fvState,
    render: () => {},
    getDesktopApi: () => undefined,
    getGatewayClient: () => null,
    safeCopyText: async () => true,
    t: (k) => k,
    onAutomationTabOpened: () => { opened += 1; },
    onAutomationTabClosed: () => { closed += 1; },
  });
  fvSvc.toggleInspectorRailTab('automation');
  assert.equal(fvState.isAutomationOpen, true);
  assert.equal(opened, 1);
  fvSvc.toggleInspectorRailTab('artifacts');
  assert.equal(fvState.isAutomationOpen, false);
  assert.equal(closed, 1);
  fvSvc.toggleInspectorRailTab('automation');
  assert.equal(opened, 2);
  fvSvc.closeInspector();
  assert.equal(fvState.isAutomationOpen, false);
  assert.equal(closed, 2);
});

test('automationService & automationMount cover polling phases, cancel edge cases, blank profiles, and SSR mount guards', async (t) => {
  // 1. Mock timers for pollRunStatusOnce across running -> cancelled/failed/error & dispose cleanup
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rpcLog = [];
  let pollAttempt = 0;
  const pollState = createBaseState({
    profiles: [{ name: '  ' }, { name: 'Ops' }, { name: 'ops' }],
    profileName: '',
  });
  const sampleJob = {
    jobId: 'j-poll',
    name: 'Poll Job',
    profile: '',
    schedule: '0 * * * *',
    promptPreview: 'p',
    promptFull: 'p',
    enabled: true,
    status: 'active',
    skill: null,
    skills: [],
    model: null,
    provider: null,
    deliver: null,
    repeat: null,
    continuity: false,
    workdir: null,
    nextRunAt: null,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    lastFireError: null,
    lastDeliveryError: null,
    pausedAt: null,
    pausedReason: null,
    noAgent: false,
    attachToSession: false,
    script: null,
    monitorScript: null,
  };
  const pollSvc = createAutomationService({
    getState: () => pollState,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async (method, params) => {
        rpcLog.push({ method, params });
        if (method === 'cron.manage') {
          return { success: true, jobs: [] };
        }
        if (method === 'cron.submit') {
          return { session_id: 'sess-1', admission_id: undefined };
        }
        if (method === 'cron.status') {
          pollAttempt += 1;
          if (pollAttempt === 1) return { status: 'running' };
          if (pollAttempt === 2) return { status: undefined, message: '  queued ok  ' };
          throw new Error('poll transient failure');
        }
        if (method === 'cron.cancel') {
          return { ok: true };
        }
        return {};
      },
    }),
    pollIntervalMs: 10,
    maxStatusPolls: 5,
    debounceMs: 25,
  });

  await pollSvc.selectTab('jobs');
  await pollSvc.togglePauseJob(sampleJob);
  await pollSvc.deleteJob(sampleJob);
  assert.equal(rpcLog.some((r) => r.method === 'cron.manage' && r.params.action === 'pause' && !('profile' in r.params)), true);
  assert.equal(rpcLog.some((r) => r.method === 'cron.manage' && r.params.action === 'remove' && !('profile' in r.params)), true);

  // cancelJobRun missing runState -> { ok: false }
  assert.deepEqual(await pollSvc.cancelJobRun(sampleJob), { ok: false });

  await pollSvc.runJobNow(sampleJob);
  t.mock.timers.tick(15);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pollState.automationRunStates['j-poll'].phase, 'running');
  t.mock.timers.tick(15);
  await Promise.resolve();
  await Promise.resolve();
  t.mock.timers.tick(15);
  await Promise.resolve();
  await Promise.resolve();

  // cancelJobRun with only admissionId
  pollState.automationRunStates['j-only-adm'] = {
    jobId: 'j-only-adm',
    phase: 'queued',
    requestId: 'rq',
    admissionId: 'adm-only',
    startedAtMs: 1,
    updatedAtMs: 1,
  };
  const cancelRes = await pollSvc.cancelJobRun({ ...sampleJob, jobId: 'j-only-adm' });
  assert.deepEqual(cancelRes, { ok: true });
  assert.equal(rpcLog.some((r) => r.method === 'cron.cancel' && r.params.admission_id === 'adm-only'), true);

  // Schedule a new poll and dispose while timers active (handles cronChanged & pollTimers cleanup)
  pollSvc.handleCronChanged('gw_1');
  await pollSvc.runJobNow(sampleJob);
  pollSvc.dispose();
  t.mock.timers.reset();

  // 2. String -32601 error & omitted gateway_running in multi-profile response
  const multiState = createBaseState({ profiles: [{ name: 'p1' }, { name: 'p2' }] });
  const multiSvc = createAutomationService({
    getState: () => multiState,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => String(e),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async () => ({ success: true, jobs: [{ job_id: 'j1', name: 'A', schedule: '0 * * * *', enabled: true }] }),
    }),
  });
  await multiSvc.loadJobs({ force: true });
  assert.equal(multiState.automationGatewayRunning, undefined);
  multiSvc.dispose();

  const strErrState = createBaseState({ profiles: [{ name: 'only-one' }] });
  const strErrSvc = createAutomationService({
    getState: () => strErrState,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => String(e),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async () => { throw '-32601 missing'; },
    }),
  });
  await strErrSvc.loadJobs({ force: true });
  assert.equal(strErrState.automationJobsState.status, 'error');
  strErrSvc.dispose();

  // 3. automationMount with empty profiles, missing document, error/loading states
  const prevDoc = globalThis.document;
  globalThis.document = undefined;
  try {
    const mountState = createBaseState({
      profiles: [],
      profileName: '',
      activeGatewayId: '',
      settingsGatewayId: '',
      automationGatewayId: '',
      inspectorFullscreen: true,
      automationJobsState: { status: 'error', message: 'boom' },
      automationBlueprintsState: { status: 'loading' },
    });
    const mountSvc = createAutomationService({
      getState: () => mountState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => null,
    });
    let mountCount = 0;
    const mountCtrl = createAutomationMountController({
      service: mountSvc,
      getState: () => mountState,
      resolveAgentAvatar: () => '',
      onOpenGatewaySettings: () => {},
      showToast: () => {},
      mountDashboard: () => { mountCount += 1; return () => {}; },
    });
    const snapErr = mountCtrl.buildSnapshot();
    assert.equal(snapErr.isFullscreen, true);
    assert.equal(snapErr.profiles[0].id, 'default');
    mountState.automationJobsState = { status: 'loading' };
    mountCtrl.buildSnapshot();
    mountCtrl.syncDesktopHost();
    assert.equal(mountCount, 0);
    await prefillDesktopAutomationCommand({
      command: '/cron list',
      getState: () => mountState,
      closeDashboard: () => {},
      openBotChat: async () => {},
      showToast: () => {},
      prefillMessage: 'prefilled',
    });
    mountCtrl.dispose();
    mountSvc.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('automationMount buildProfiles isolates by selectedGw and selectGateway resets profileFilter', async () => {
  const state = createBaseState({
    automationGatewayId: 'gw-a',
    automationProfileFilter: 'alpha-analyst',
    profiles: [
      { name: 'beta-coder', displayName: 'Beta Coder', gatewayId: 'gw-b' },
      { name: 'default', displayName: 'Beta Default', gatewayId: 'gw-b', isDefault: true },
      { name: 'alpha-analyst', displayName: 'Alpha Analyst', gatewayId: 'gw-a' },
      { name: 'default', displayName: 'Alpha Default', gatewayId: 'gw-a', isDefault: true },
      { name: 'shared-legacy', displayName: 'Shared Legacy' },
    ],
  });
  const svc = createAutomationService({
    getState: () => state,
    getGatewayClient: () => null,
    getRestClient: () => null,
    render: () => {},
    showToast: () => {},
    t: (k) => k,
    describeRpcError: (e) => String(e),
  });
  const mount = createAutomationMountController({
    service: svc,
    getState: () => state,
    resolveAgentAvatar: (name, gw) => `${gw}:${name}`,
    onOpenGatewaySettings: () => {},
    showToast: () => {},
    render: () => {},
  });

  // 1. Scoped to gw-a: includes only gw-a + unscoped profiles (never gw-b's beta-coder)
  const snapA = mount.buildSnapshot();
  assert.deepEqual(
    snapA.profiles.map((p) => p.id),
    ['alpha-analyst', 'default', 'shared-legacy'],
  );

  // 2. Scoped to gw-empty (no matching profiles): falls back cleanly to state.profileName without leaking gw-b
  state.automationGatewayId = 'gw-empty';
  state.profiles = state.profiles.filter((p) => Boolean(p.gatewayId));
  const snapEmpty = mount.buildSnapshot();
  assert.deepEqual(
    snapEmpty.profiles.map((p) => p.id),
    ['default'],
  );

  // 3. selectGateway resets automationProfileFilter to 'all'
  state.automationGatewayId = 'gw-a';
  state.automationProfileFilter = 'alpha-analyst';
  svc.selectGateway('gw-b');
  assert.equal(state.automationGatewayId, 'gw-b');
  assert.equal(state.automationProfileFilter, 'all');

  // 4. Without selectedGw, all profiles pass through cleanly
  state.automationGatewayId = '';
  state.settingsGatewayId = '';
  state.activeGatewayId = '';
  assert.equal(mount.buildSnapshot().profiles.length, 4);

  mount.dispose();
  svc.dispose();
});
