import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutomationService } from '../../dist/renderer/services/automationService.mjs';
import { createAutomationMountController } from '../../dist/renderer/services/automationMount.mjs';

function makeState(overrides = {}) {
  return {
    gatewayUrl: 'http://127.0.0.1:9119',
    gatewayConnected: true,
    activeGatewayId: 'gw-1',
    settingsGatewayId: 'gw-1',
    profileName: 'default',
    profiles: [{ name: 'default', displayName: 'Default', isDefault: true }],
    activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw-1' },
    isAutomationOpen: true,
    automationTab: 'jobs',
    automationProfileFilter: 'all',
    automationGatewayId: 'gw-1',
    automationJobsState: { status: 'ready', data: [] },
    automationBlueprintsState: { status: 'ready', data: [] },
    automationRunStates: {},
    automationPendingJobIds: [],
    automationGatewayRunning: true,
    ...overrides,
  };
}

const sampleJob = {
  jobId: 'job-recover',
  name: 'Recover Job',
  profile: 'default',
  schedule: '0 9 * * *',
  promptPreview: 'Check',
  promptFull: 'Check',
  enabled: true,
  status: 'active',
  skill: null,
  skills: [],
  model: null,
  provider: null,
  deliver: 'origin',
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

test('automationService transitions stuck cron.status poll errors and maxStatusPolls timeout to failed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const state = makeState();
    let mode = 'consecutive_errors';
    let listCalls = 0;

    const svc = createAutomationService({
      getState: () => state,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => (e instanceof Error ? e.message : String(e)),
      getGatewayClient: () => ({
        getState: () => 'CONNECTED',
        call: async (method) => {
          if (method === 'cron.manage') {
            listCalls += 1;
            return { success: true, jobs: [] };
          }
          if (method === 'cron.submit') {
            if (mode === 'immediate_completed') {
              return { ok: true, status: 'completed', session_id: 's-done', admission_id: 'a-done' };
            }
            if (mode === 'immediate_failed') {
              return { ok: false, status: 'failed', message: 'Immediate reject', session_id: 's-fail' };
            }
            return { session_id: 's-1', admission_id: 'a-1' };
          }
          if (method === 'cron.status') {
            if (mode === 'always_running') return { status: 'running' };
            throw new Error('status rpc boom');
          }
          return {};
        },
      }),
      pollIntervalMs: 10,
      maxStatusPolls: 5,
    });

    // 1. 3 consecutive cron.status errors recover runState to failed instead of staying queued forever
    await svc.runJobNow(sampleJob);
    assert.equal(state.automationRunStates[sampleJob.jobId].phase, 'queued');
    for (let i = 0; i < 3; i += 1) {
      t.mock.timers.tick(15);
      await Promise.resolve();
      await Promise.resolve();
    }
    assert.equal(state.automationRunStates[sampleJob.jobId].phase, 'failed');
    assert.equal(state.automationRunStates[sampleJob.jobId].message, 'status rpc boom');

    // 2. Reaching maxStatusPolls while still running transitions to failed and reloads jobs
    mode = 'always_running';
    const listBefore = listCalls;
    await svc.runJobNow(sampleJob);
    for (let i = 0; i < 5; i += 1) {
      t.mock.timers.tick(15);
      await Promise.resolve();
      await Promise.resolve();
    }
    assert.equal(state.automationRunStates[sampleJob.jobId].phase, 'failed');
    assert.equal(state.automationRunStates[sampleJob.jobId].message, 'automation.runFailedLabel');
    assert.ok(listCalls > listBefore);

    // 3. Immediate terminal status on cron.submit settles directly without polling
    mode = 'immediate_completed';
    await svc.runJobNow(sampleJob);
    assert.equal(state.automationRunStates[sampleJob.jobId].phase, 'completed');

    mode = 'immediate_failed';
    await svc.runJobNow(sampleJob);
    assert.equal(state.automationRunStates[sampleJob.jobId].phase, 'failed');
    assert.equal(state.automationRunStates[sampleJob.jobId].message, 'Immediate reject');

    svc.dispose();
  } finally {
    t.mock.timers.reset();
  }
});

test('automationMount buildSnapshotFingerprint detects job edits, enabled toggles, lastError, and run messages', () => {
  const state = makeState({
    automationJobsState: { status: 'ready', data: [{ ...sampleJob }] },
  });
  const svc = createAutomationService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => String(e),
    getGatewayClient: () => null,
  });

  let hostUpdates = 0;
  const hostEl = { id: 'react-automation-host' };
  const prevDoc = globalThis.document;
  globalThis.document = {
    getElementById: (id) => (id === 'react-automation-host' ? hostEl : null),
  };

  try {
    const mount = createAutomationMountController({
      service: svc,
      getState: () => state,
      render: () => {},
      showToast: () => {},
      t: (k) => k,
      resolveAgentAvatar: () => '',
      onOpenGatewaySettings: () => {},
      mountDashboard: () => () => {
        hostUpdates += 1;
      },
    });

    mount.syncDesktopHost();
    mount.syncDesktopHost();
    assert.equal(hostUpdates, 0);

    // Name edit triggers re-render
    state.automationJobsState = { status: 'ready', data: [{ ...sampleJob, name: 'Renamed' }] };
    mount.syncDesktopHost();
    assert.equal(hostUpdates, 1);

    // Enabled toggle triggers re-render
    state.automationJobsState = { status: 'ready', data: [{ ...sampleJob, name: 'Renamed', enabled: false }] };
    mount.syncDesktopHost();
    assert.equal(hostUpdates, 2);

    // lastError change triggers re-render
    state.automationJobsState = { status: 'ready', data: [{ ...sampleJob, name: 'Renamed', enabled: false, lastError: 'bad' }] };
    mount.syncDesktopHost();
    assert.equal(hostUpdates, 3);

    // runState message change triggers re-render
    state.automationRunStates = {
      [sampleJob.jobId]: { jobId: sampleJob.jobId, phase: 'running', requestId: 'r', startedAtMs: 1, updatedAtMs: 2, message: 'step 1' },
    };
    mount.syncDesktopHost();
    assert.equal(hostUpdates, 4);

    mount.dispose();
  } finally {
    globalThis.document = prevDoc;
    svc.dispose();
  }
});

test('automationService re-fetches jobs via ensureLoaded when roster expands after initial load', async () => {
  const state = makeState({
    automationJobsState: { status: 'idle' },
  });
  const queriedProfiles = [];
  const svc = createAutomationService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => String(e),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async (method, params = {}) => {
        if (method === 'cron.manage' && params.action === 'list') {
          queriedProfiles.push(params.profile);
          return {
            success: true,
            jobs: params.profile === 'ops'
              ? [{ ...sampleJob, job_id: 'ops-1', name: 'Ops Job', profile: 'ops' }]
              : [],
          };
        }
        return {};
      },
    }),
  });

  await svc.loadJobs();
  assert.deepEqual(queriedProfiles, ['default']);

  // Cached ready state with unchanged profiles skips duplicate fetch
  await svc.loadJobs();
  assert.deepEqual(queriedProfiles, ['default']);

  // Once profiles.list adds 'ops', ensureLoaded() must invalidate cache and fetch 'ops' jobs
  state.profiles = [
    { name: 'default', displayName: 'Default', isDefault: true },
    { name: 'ops', displayName: 'Ops Bot', isDefault: false },
  ];
  await svc.ensureLoaded();
  assert.ok(queriedProfiles.includes('ops'));
  assert.equal(state.automationJobsState.status, 'ready');
  assert.equal(state.automationJobsState.data.length, 1);
  assert.equal(state.automationJobsState.data[0].jobId, 'ops-1');
  svc.dispose();
});

test('automationService skips run-status poll scheduling when response omits session_id and admission_id', async () => {
  const state = makeState({
    automationJobsState: { status: 'ready', data: [{ ...sampleJob, jobId: 'no-id-job', name: 'NoId', profile: 'default', schedule: '0 9 * * *', promptPreview: 'p', promptFull: 'p', enabled: true, status: 'active', lastError: null, deliver: 'origin', repeat: null, continuity: false, script: null, monitorScript: null, nextRunAt: null, lastRunAt: null, lastFireError: null, lastDeliveryError: null }] },
  });
  const svc = createAutomationService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: () => {},
    describeRpcError: (e) => String(e),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async (method) => (method === 'cron.submit' ? { ok: true, status: 'running' } : { success: true, jobs: [] }),
    }),
  });
  const res = await svc.runJobNow(state.automationJobsState.data[0]);
  assert.equal(res.ok, true);
  svc.dispose();
});
