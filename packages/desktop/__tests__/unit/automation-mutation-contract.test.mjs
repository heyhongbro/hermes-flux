/**
 * 定时任务 Service、Mount 与 FileViewer 增量契约补充测试
 * (packages/desktop/__tests__/unit/automation-mutation-contract.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createAutomationService } from '../../dist/renderer/services/automationService.mjs';
import {
  createAutomationMountController,
  prefillDesktopAutomationCommand,
} from '../../dist/renderer/services/automationMount.mjs';
import { createFileViewerService } from '../../dist/renderer/services/fileViewerService.mjs';

function makeState(overrides = {}) {
  return {
    gatewayUrl: 'http://127.0.0.1:8642',
    gatewayConnected: true,
    activeGatewayId: 'gw-active',
    settingsGatewayId: 'gw-settings',
    profileName: 'default',
    profiles: [
      { name: 'default', displayName: 'Default Bot', avatar: '/def.png', isDefault: true },
      { name: 'ops', displayName: '', avatar: '' },
    ],
    activeFocus: { type: 'bot', botName: 'default', gatewayId: 'gw-active' },
    rightPodMode: { kind: 'status' },
    inspectorCollapsed: false,
    inspectorFullscreen: false,
    activeInspectorTab: 'preview',
    openFiles: [],
    artifacts: [],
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

function makeJob(overrides = {}) {
  return {
    jobId: 'j1',
    name: 'Morning',
    profile: 'default',
    schedule: '0 9 * * *',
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
    ...overrides,
  };
}

test('fileViewerService automation tab transitions synchronize isAutomationOpen, close callbacks, and bindEvents skip', () => {
  const events = [];
  const st = makeState({
    rightPodMode: { kind: 'status' },
    isAutomationOpen: true,
    activeInspectorTab: 'preview',
    fileTreeState: { status: 'idle' },
    workspaceCwd: '/repo',
  });

  const svc = createFileViewerService({
    getState: () => st,
    render: () => events.push('render'),
    getDesktopApi: () => undefined,
    getGatewayClient: () => null,
    safeCopyText: async () => true,
    t: (k) => k,
    onInspectorStateChange: () => events.push('stateChange'),
    onAutomationTabOpened: () => events.push('autoOpen'),
    onAutomationTabClosed: () => events.push('autoClose'),
  });

  // Switching from status pod with stale isAutomationOpen=true to 'preview' closes automation & starts tree loading
  svc.toggleInspectorRailTab('preview');
  assert.equal(st.isAutomationOpen, false);
  assert.equal(st.activeInspectorTab, 'preview');
  assert.equal(events.includes('autoClose'), true);
  assert.equal(st.fileTreeState.status, 'loading');

  // bindEvents while activeInspectorTab='automation' must NOT trigger loadFileTree
  st.rightPodMode = { kind: 'files' };
  st.activeInspectorTab = 'automation';
  st.fileTreeState = { status: 'idle' };
  const prevDoc = globalThis.document;
  globalThis.document = { body: {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] };
  try {
    svc.bindEvents();
  } finally {
    globalThis.document = prevDoc;
  }
  assert.equal(st.fileTreeState.status, 'idle');

  // Switching to 'artifacts' while isAutomationOpen=false & activeInspectorTab='automation' fires autoClose once, no tree load
  events.length = 0;
  svc.toggleInspectorRailTab('artifacts');
  assert.equal(st.isAutomationOpen, false);
  assert.equal(st.activeInspectorTab, 'artifacts');
  assert.equal(events.includes('autoClose'), true);
  assert.equal(st.fileTreeState.status, 'idle');

  // Switching to 'preview' from 'artifacts' does not emit autoClose, does start loadFileTree
  events.length = 0;
  svc.toggleInspectorRailTab('preview');
  assert.equal(events.includes('autoClose'), false);
  assert.equal(st.fileTreeState.status, 'loading');

  // Closing inspector when wasAutomation=false does not emit autoClose
  events.length = 0;
  svc.closeInspector();
  assert.equal(st.inspectorCollapsed, true);
  assert.equal(events.includes('autoClose'), false);
  assert.equal(events.includes('stateChange'), true);
});

test('automationService covers createJob params, REST fallbacks, status phase mapping, and lifecycle guards', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const rpcCalls = [];
    const restCalls = [];
    const toasts = [];
    const renders = [];
    const st = makeState({
      automationGatewayId: 'gw-auto',
      profiles: [{ name: 'default', displayName: 'Default' }],
    });

    const svc = createAutomationService({
      getState: () => st,
      render: () => renders.push({ pending: [...st.automationPendingJobIds], jobs: st.automationJobsState.status }),
      t: (k, p) => (p ? `${k}:${JSON.stringify(p)}` : k),
      showToast: (m) => toasts.push(m),
      describeRpcError: (e) => (e instanceof Error ? `rpc:${e.message}` : `raw:${String(e)}`),
      getGatewayClient: () => null,
      getClientForGateway: (gwId) => ({
        getState: () => 'CONNECTED',
        call: async (method, params) => {
          rpcCalls.push({ gwId, method, params });
          if (method === 'cron.manage' && params.action === 'add') {
            if (params.name === 'fail-flag') return { success: false, error: '   ' };
            if (params.name === 'throw-err') throw new Error('rpc down');
            return { success: true };
          }
          if (method === 'cron.manage' && params.action === 'list') {
            return { success: true, jobs: [{ job_id: 'j-rest', name: 'R', schedule: '0 9 * * *', enabled: true }] };
          }
          if (method === 'cron.submit') {
            const err = new Error('Method Not Found');
            err.code = -32601;
            throw err;
          }
          if (method === 'cron.cancel') {
            return { ok: false };
          }
          return { status: 'succeeded' };
        },
      }),
      getHttpProxy: () => async (req) => {
        restCalls.push(req);
        if (req.path === '/api/cron/jobs') {
          return { running: false, jobs: [{ job_id: 'rest-1', name: 'REST1', schedule: '0 * * * *', enabled: true }] };
        }
        return { ok: true };
      },
      getRestTarget: (gwId) => ({ baseUrl: `http://127.0.0.1:8642/${gwId}`, ticket: 'tk-1' }),
      resolveFocusedGatewayId: () => 'gw-focused',
      pollIntervalMs: 20,
      maxStatusPolls: 2,
      debounceMs: 10,
    });

    // createJob trims fields and includes optional deliver/repeat/continuity only when non-empty/truthy
    const okRes = await svc.createJob({
      name: '  Daily Brief  ',
      profile: ' default ',
      schedule: ' 0 9 * * * ',
      prompt: ' summarize ',
      deliver: ' origin ',
      repeat: ' 3 ',
      continuity: true,
    });
    assert.equal(okRes.ok, true);
    const addCall = rpcCalls.find((c) => c.method === 'cron.manage' && c.params.action === 'add');
    assert.deepEqual(addCall.params, {
      action: 'add',
      name: 'Daily Brief',
      schedule: '0 9 * * *',
      prompt: 'summarize',
      profile: 'default',
      deliver: 'origin',
      repeat: '3',
      continuity: true,
    });
    assert.equal(addCall.gwId, 'gw-auto');

    // createJob omitting optional fields & testing success:false default message + throw branch
    await svc.createJob({ name: 'Bare', profile: 'default', schedule: '0 * * * *', prompt: 'hi' });
    const bareCall = rpcCalls.filter((c) => c.params.action === 'add')[1];
    assert.equal('deliver' in bareCall.params, false);
    assert.equal('repeat' in bareCall.params, false);
    assert.equal('continuity' in bareCall.params, false);

    const failFlagRes = await svc.createJob({ name: 'fail-flag', profile: 'default', schedule: '0 * * * *', prompt: 'x' });
    assert.deepEqual(failFlagRes, { ok: false, message: 'rpc:cron.manage failed' });
    const throwRes = await svc.createJob({ name: 'throw-err', profile: 'default', schedule: '0 * * * *', prompt: 'x' });
    assert.deepEqual(throwRes, { ok: false, message: 'rpc:rpc down' });

    // runJobNow falls back to REST when cron.submit throws -32601 & updates state to queued
    const runRes = await svc.runJobNow(makeJob({ jobId: 'j-rest-run', profile: 'ops' }));
    assert.equal(runRes.ok, true);
    assert.equal(restCalls.some((r) => r.method === 'POST' && r.path.includes('j-rest-run') && r.baseUrl === 'http://127.0.0.1:8642/gw-auto' && r.ticket === 'tk-1'), true);
    assert.equal(st.automationRunStates['j-rest-run'].phase, 'queued');

    // cancelJobRun when res.ok is false returns { ok: false } without marking cancelled
    st.automationRunStates['j-cancel-fail'] = {
      jobId: 'j-cancel-fail',
      phase: 'running',
      requestId: 'rq1',
      sessionId: 's1',
      startedAtMs: 1,
      updatedAtMs: 1,
    };
    assert.deepEqual(await svc.cancelJobRun(makeJob({ jobId: 'j-cancel-fail' })), { ok: false });
    assert.equal(st.automationRunStates['j-cancel-fail'].phase, 'running');

    // openDashboard & closeDashboard without onCloseDesktopRightPod + gateway switch & same-gateway noop
    st.isAutomationOpen = false;
    svc.openDashboard({ tab: 'blueprints', profileFilter: 'ops', gatewayId: 'gw-other' });
    assert.equal(st.isAutomationOpen, true);
    assert.equal(st.automationTab, 'blueprints');
    assert.equal(st.automationProfileFilter, 'ops');
    assert.equal(st.automationGatewayId, 'gw-other');
    svc.selectGateway('gw-other');
    svc.closeDashboard();
    assert.equal(st.isAutomationOpen, false);
    svc.closeDashboard();

    // handleCronChanged ignores mismatched gateway & clears previous timer when debounced twice
    st.automationGatewayId = 'gw-auto';
    svc.handleCronChanged('gw-wrong');
    svc.handleCronChanged('gw-auto');
    svc.handleCronChanged('gw-auto');
    t.mock.timers.tick(15);
    await Promise.resolve();

    svc.dispose();
  } finally {
    t.mock.timers.reset();
  }
});

test('automationMount actions forwarding, fingerprint diffs, and prefillDesktopAutomationCommand edge cases', async () => {
  const prevDoc = globalThis.document;
  const events = [];
  let dispatchedInput = false;
  let focused = false;
  const fakeHost = { nodeType: 1 };
  const fakeInput = {
    value: '',
    dispatchEvent: () => {
      dispatchedInput = true;
    },
    focus: () => {
      focused = true;
    },
  };
  globalThis.document = {
    getElementById: (id) =>
      id === 'react-automation-host' ? fakeHost : id === 'dock-prompt-input' ? fakeInput : null,
  };

  try {
    const st = makeState({
      isAutomationOpen: true,
      automationJobsState: {
        status: 'ready',
        data: [makeJob({ jobId: 'j1', nextRunAt: '2026-12-09T10:00:00Z', lastRunAt: '2026-12-09T09:00:00Z' })],
      },
      automationBlueprintsState: { status: 'ready', data: [], warning: 'warn-1' },
      automationRunStates: { j1: { jobId: 'j1', phase: 'running', requestId: 'r1', startedAtMs: 1, updatedAtMs: 2 } },
      automationPendingJobIds: ['j1'],
      automationGatewayRunning: true,
    });

    const svcCalls = [];
    const fakeService = {
      closeDashboard: () => svcCalls.push(['close']),
      toggleFullscreen: () => svcCalls.push(['fs']),
      selectTab: (tab) => svcCalls.push(['tab', tab]),
      selectProfileFilter: (p) => svcCalls.push(['filter', p]),
      selectGateway: (g) => svcCalls.push(['gw', g]),
      ensureLoaded: async (opts) => svcCalls.push(['ensure', opts]),
      createJob: async (d) => { svcCalls.push(['create', d.name]); return { ok: true }; },
      togglePauseJob: async (j) => { svcCalls.push(['pause', j.jobId]); return { ok: true }; },
      deleteJob: async (j) => { svcCalls.push(['del', j.jobId]); return { ok: true }; },
      runJobNow: async (j) => { svcCalls.push(['run', j.jobId]); return { ok: true }; },
      cancelJobRun: async (j) => { svcCalls.push(['cancel', j.jobId]); return { ok: true }; },
    };

    let renderCalls = 0;
    const ctrl = createAutomationMountController({
      service: fakeService,
      getState: () => st,
      getGatewayItems: () => [{ id: 'gw-settings', status: 'disconnected', enabled: true }],
      onSelectGateway: (gw) => events.push(['onSelectGw', gw]),
      onConnectGateway: (gw) => events.push(['onConnectGw', gw]),
      onToggleGatewayEnabled: (gw, en) => events.push(['onToggleGw', gw, en]),
      resolveAgentAvatar: (name, gw) => `/avatar/${gw}/${name}.png`,
      onOpenGatewaySettings: () => events.push(['openGwSettings']),
      onPrefillDesktopChat: (cmd, prof) => events.push(['prefillDesktop', cmd, prof]),
      onPrefillMobileChat: (cmd, prof) => events.push(['prefillMobile', cmd, prof]),
      isMobileViewport: () => false,
      showToast: (m) => events.push(['toast', m]),
      mountDashboard: (_host, getSnap) => {
        getSnap();
        return () => {
          renderCalls += 1;
          getSnap();
        };
      },
    });

    const snap = ctrl.buildSnapshot();
    assert.equal(snap.gatewayConnected, false);
    assert.equal(snap.profiles[1].displayName, 'ops');
    assert.equal(snap.profiles[1].avatar, '/avatar/gw-settings/ops.png');

    // syncDesktopHost mount -> deduplicate -> re-render on each state change
    ctrl.syncDesktopHost();
    ctrl.syncDesktopHost();
    assert.equal(renderCalls, 0);
    st.automationGatewayRunning = false;
    ctrl.syncDesktopHost();
    assert.equal(renderCalls, 1);
    st.automationJobsState = {
      status: 'ready',
      data: [makeJob({ jobId: 'j1', status: 'paused', nextRunAt: '2026-12-09T11:00:00Z' })],
    };
    ctrl.syncDesktopHost();
    assert.equal(renderCalls, 2);

    // Trigger all Actions forwards
    const acts = ctrl.getActions();
    acts.onClose();
    acts.onToggleFullscreen();
    acts.onSelectTab('blueprints');
    acts.onSelectProfileFilter('ops');
    acts.onSelectGateway('gw-2');
    acts.onConnectGateway('gw-2');
    acts.onToggleGatewayEnabled('gw-2', false);
    acts.onOpenGatewaySettings();
    acts.onRefresh();
    await acts.onCreateJob({ name: 'J', profile: 'default', schedule: '0 * * * *', prompt: 'go' });
    await acts.onTogglePauseJob(makeJob());
    await acts.onDeleteJob(makeJob());
    await acts.onRunJobNow(makeJob());
    await acts.onCancelJobRun(makeJob());
    acts.onPrefillChatCommand('/cron x', 'ops');
    acts.onNotify('hello');
    assert.equal(svcCalls.some(([k]) => k === 'fs'), true);
    assert.equal(svcCalls.some(([k]) => k === 'create'), true);
    assert.equal(events.some(([k, gw]) => k === 'onSelectGw' && gw === 'gw-2'), true);
    assert.equal(events.some(([k, m]) => k === 'toast' && m === 'hello'), true);

    // prefillDesktopAutomationCommand skips openBotChat when already focused on targetProfile
    let openedBots = [];
    let closedDash = 0;
    await prefillDesktopAutomationCommand({
      command: '/cron ok',
      targetProfile: 'default',
      getState: () => st,
      closeDashboard: () => { closedDash += 1; },
      openBotChat: async (p, gw) => { openedBots.push([p, gw]); },
      showToast: (m) => events.push(['toast', m]),
      prefillMessage: 'done',
    });
    assert.equal(closedDash, 1);
    assert.deepEqual(openedBots, []);
    assert.equal(fakeInput.value, '/cron ok');
    assert.equal(dispatchedInput, true);
    assert.equal(focused, true);

    // prefillDesktopAutomationCommand switches bot using automationGatewayId fallback when not focused
    st.automationGatewayId = 'gw-auto';
    await prefillDesktopAutomationCommand({
      command: '/cron ops',
      targetProfile: 'ops',
      getState: () => st,
      closeDashboard: () => {},
      openBotChat: async (p, gw) => { openedBots.push([p, gw]); },
      showToast: () => {},
      prefillMessage: 'done',
    });
    assert.deepEqual(openedBots, [['ops', 'gw-auto']]);
    ctrl.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('automationService exhaustively exercises status mappers, pending ids, poll bounds, silent reloads, and REST fallbacks', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // 1. All mapSubmitOrStatusPhase variants & isTerminalRunPhase stopping polls + triggering silent reload
    const phaseCases = [
      ['done', 'completed', true],
      ['ok', 'completed', true],
      ['completed', 'completed', true],
      ['error', 'failed', true],
      ['rejected', 'failed', true],
      ['missing', 'failed', true],
      ['failed', 'failed', true],
      ['canceled', 'cancelled', true],
      ['aborted', 'cancelled', true],
      ['cancelled', 'cancelled', true],
      ['accepted', 'queued', false],
      ['queued', 'queued', false],
      ['weird-phase', 'queued', false],
    ];
    for (const [rawStatus, expectedPhase, expectedTerminal] of phaseCases) {
      let statusCalls = 0;
      let listCalls = 0;
      let renderCount = 0;
      const st = makeState({
        profiles: [{ name: 'default', displayName: 'Default' }],
        automationJobsState: { status: 'ready', data: [] },
      });
      const seenStatuses = [];
      const svc = createAutomationService({
        getState: () => st,
        render: () => {
          renderCount += 1;
          seenStatuses.push(st.automationJobsState.status);
        },
        t: (k) => k,
        showToast: () => {},
        describeRpcError: (e) => String(e),
        getGatewayClient: () => ({
          getState: () => 'CONNECTED',
          call: async (method) => {
            if (method === 'cron.submit') return { admission_id: `adm-${rawStatus}` };
            if (method === 'cron.status') {
              statusCalls += 1;
              return { status: rawStatus };
            }
            if (method === 'cron.manage') {
              listCalls += 1;
              return { success: true, jobs: [] };
            }
            return {};
          },
        }),
        pollIntervalMs: 10,
        maxStatusPolls: 2,
      });
      const r = await svc.runJobNow(makeJob({ jobId: `j-${rawStatus}` }));
      assert.equal(r.ok, true);
      t.mock.timers.tick(15);
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(statusCalls, 1);
      assert.equal(st.automationRunStates[`j-${rawStatus}`].phase, expectedPhase);
      if (expectedTerminal) {
        t.mock.timers.tick(20);
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(statusCalls, 1);
        assert.equal(listCalls, 1);
        assert.equal(seenStatuses.includes('loading'), false);
      } else {
        t.mock.timers.tick(15);
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(statusCalls, 2);
        // Attempt >= maxStatusPolls(2) stops further polling
        t.mock.timers.tick(15);
        await Promise.resolve();
        assert.equal(statusCalls, 2);
      }
      assert.equal(renderCount >= 2, true);
      svc.dispose();
    }

    // 2. addPendingJobId / removePendingJobId during deferred RPC + silent reload checks
    let resolveDeferred;
    const pendingGate = new Promise((r) => { resolveDeferred = r; });
    const pendingState = makeState({
      profiles: [{ name: 'default', displayName: 'Default' }],
      automationJobsState: { status: 'ready', data: [makeJob({ jobId: 'jp', enabled: true })] },
    });
    const pendingSnapshots = [];
    const pendingSvc = createAutomationService({
      getState: () => pendingState,
      render: () => pendingSnapshots.push([...pendingState.automationPendingJobIds]),
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => ({
        getState: () => 'CONNECTED',
        call: async (_m, params) => {
          if (params?.action === 'pause') return pendingGate;
          return { success: true, jobs: [] };
        },
      }),
    });
    const pausePromise = pendingSvc.togglePauseJob(makeJob({ jobId: 'jp', enabled: true }));
    assert.deepEqual(pendingState.automationPendingJobIds, ['jp']);
    resolveDeferred({ success: true });
    await pausePromise;
    assert.deepEqual(pendingState.automationPendingJobIds, []);
    assert.equal(pendingSnapshots.some((arr) => arr.includes('jp')), true);
    pendingSvc.dispose();

    // 3. isRpcMethodNotFound variants + single/multi REST fallbacks + selectTab ready vs idle
    let methodNotFoundErr = 123;
    let restCallCount = 0;
    let runningOverride = true;
    const restState = makeState({ profiles: [{ name: 'only', displayName: 'Only' }] });
    const rpcErrSvc = createAutomationService({
      getState: () => restState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => `desc:${typeof e === 'object' && e && 'message' in e ? e.message : String(e)}`,
      getGatewayClient: () => ({
        getState: () => 'CONNECTED',
        call: async () => { throw methodNotFoundErr; },
      }),
      getHttpProxy: () => async () => {
        restCallCount += 1;
        return {
          ...(runningOverride !== undefined ? { running: runningOverride } : {}),
          jobs: [{ job_id: 'rj1', name: 'REST Job', schedule: '0 * * * *', enabled: true }],
        };
      },
      getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642' }),
    });

    // Primitive non-string error -> does NOT fallback to REST
    await rpcErrSvc.loadJobs({ force: true });
    assert.equal(restState.automationJobsState.status, 'error');
    assert.equal(restCallCount, 0);

    // Non-matching string -> does NOT fallback
    methodNotFoundErr = 'plain error';
    await rpcErrSvc.loadJobs({ force: true });
    assert.equal(restState.automationJobsState.status, 'error');
    assert.equal(restCallCount, 0);

    // Object with non-string message & non -32601 code -> does NOT fallback
    methodNotFoundErr = { code: 500, message: 404 };
    await rpcErrSvc.loadJobs({ force: true });
    assert.equal(restState.automationJobsState.status, 'error');
    assert.equal(restCallCount, 0);

    // Object with { message: 'Method Not Found' } -> falls back to REST and preserves running:true / undefined
    methodNotFoundErr = { message: 'Method Not Found' };
    await rpcErrSvc.loadJobs({ force: true });
    assert.equal(restState.automationJobsState.status, 'ready');
    assert.equal(restState.automationGatewayRunning, true);
    assert.equal(restCallCount, 1);

    runningOverride = undefined;
    await rpcErrSvc.loadJobs({ force: true });
    assert.equal(restState.automationGatewayRunning, undefined);
    assert.equal(restCallCount, 2);

    // Multi-profile mixed error (one -32601, one 500) -> does NOT fallback to REST
    restState.profiles = [{ name: 'p1' }, { name: 'p2' }];
    const mixedSvc = createAutomationService({
      getState: () => restState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e?.message || e),
      getGatewayClient: () => ({
        getState: () => 'CONNECTED',
        call: async (_m, p) => {
          if (p.profile === 'p1') throw { code: -32601 };
          throw new Error('500 boom');
        },
      }),
      getHttpProxy: () => async () => {
        restCallCount += 1;
        return { jobs: [] };
      },
      getRestTarget: () => ({ baseUrl: 'http://127.0.0.1:8642' }),
    });
    const beforeMixedRest = restCallCount;
    await mixedSvc.loadJobs({ force: true });
    assert.equal(restCallCount, beforeMixedRest);
    assert.equal(restState.automationJobsState.status, 'error');

    // selectTab when already 'ready' must NOT fire loadJobs/loadBlueprints
    let tabRpcCount = 0;
    const tabState = makeState({
      automationJobsState: { status: 'ready', data: [] },
      automationBlueprintsState: { status: 'ready', data: [] },
    });
    const tabSvc = createAutomationService({
      getState: () => tabState,
      render: () => {},
      t: (k) => k,
      showToast: () => {},
      describeRpcError: (e) => String(e),
      getGatewayClient: () => ({
        getState: () => 'CONNECTED',
        call: async () => { tabRpcCount += 1; return { success: true, jobs: [] }; },
      }),
    });
    tabSvc.selectTab('blueprints');
    tabSvc.selectTab('jobs');
    await Promise.resolve();
    assert.equal(tabRpcCount, 0);

    rpcErrSvc.dispose();
    mixedSvc.dispose();
    tabSvc.dispose();
  } finally {
    t.mock.timers.reset();
  }
});

test('automationService.updateJob creates new job, preserves pause, removes old, and guards scripts/failures', async () => {
  const rpcCalls = [];
  const toasts = [];
  const state = makeState({
    profiles: [{ name: 'default', displayName: 'Default' }],
    automationJobsState: { status: 'ready', data: [] },
  });
  let addOk = true;
  const svc = createAutomationService({
    getState: () => state,
    render: () => {},
    t: (k) => k,
    showToast: (m) => toasts.push(m),
    describeRpcError: (e) => String(e?.message || e),
    getGatewayClient: () => ({
      getState: () => 'CONNECTED',
      call: async (method, params) => {
        rpcCalls.push([method, params]);
        if (method === 'cron.manage' && params.action === 'add') {
          if (!addOk) return { success: false, error: 'add failed' };
          return { success: true, job: { id: 'created-new-id' } };
        }
        if (method === 'cron.manage' && params.action === 'list') {
          return { success: true, jobs: [] };
        }
        return { success: true };
      },
    }),
  });

  // 1. Script job is safely rejected
  const scriptRes = await svc.updateJob(
    makeJob({ jobId: 'script-1', noAgent: true }),
    { name: 'X', profile: 'default', schedule: '0 9 * * *', prompt: 'P', continuity: false },
  );
  assert.equal(scriptRes.ok, false);
  assert.equal(rpcCalls.length, 0);

  // 2. Add failure leaves old job intact (no remove called)
  addOk = false;
  const failRes = await svc.updateJob(
    makeJob({ jobId: 'old-1', enabled: true }),
    { name: 'Updated', profile: 'default', schedule: '0 9 * * *', prompt: 'New prompt', continuity: false },
  );
  assert.equal(failRes.ok, false);
  assert.equal(rpcCalls.some(([, p]) => p.action === 'remove'), false);

  // 3. Paused job update calls add -> pause(newId) -> remove(oldId) -> list
  addOk = true;
  rpcCalls.length = 0;
  const okRes = await svc.updateJob(
    makeJob({ jobId: 'old-2', enabled: false, profile: 'default' }),
    { name: 'Paused Edited', profile: 'default', schedule: '0 10 * * *', prompt: 'Hello', deliver: 'origin', repeat: '3', continuity: true },
  );
  assert.equal(okRes.ok, true);
  assert.deepEqual(
    rpcCalls.map(([, p]) => p.action),
    ['add', 'pause', 'remove', 'list'],
  );
  assert.equal(rpcCalls[1][1].name, 'created-new-id');
  assert.equal(rpcCalls[2][1].name, 'old-2');
  assert.equal(toasts.includes('automation.jobUpdatedNotice'), true);
  svc.dispose();
});
