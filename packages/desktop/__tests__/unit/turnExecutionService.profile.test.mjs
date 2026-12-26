/**
 * TurnExecutionService isolated-profile 透传、Extra inputs 回退、resume required 重试与 truncateAndSubmit 回归单测
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnExecutionService } from '../../dist/renderer/services/turnExecutionService.mjs';
import { resolveNewSessionProfile } from '../../dist/renderer/services/sessionCreatePayload.mjs';
import { createMockTurnDeps } from './helpers/turnExecutionHarness.mjs';

test('turnExecutionService: prompt.submit forwards profile, falls back on Extra inputs, auto-resumes on permission_denied, and truncateAndSubmit forwards profile', async () => {
  // 1. Standard sendMessage sends profile in prompt.submit
  {
    const { deps, rpcCalls } = createMockTurnDeps({
      state: { profileName: 'e2e-local', sessions: [] },
    });
    const service = createTurnExecutionService(deps);
    await service.sendMessage('hello isolated');
    const submitCall = rpcCalls.find((c) => c.method === 'prompt.submit');
    assert.ok(submitCall);
    assert.equal(submitCall.params.profile, 'e2e-local');
  }

  // 2. Old gateway returning Extra inputs triggers fallback without profile
  {
    const calls = [];
    const { deps, state } = createMockTurnDeps({
      state: { profileName: 'e2e-local', sessions: [] },
      gatewayClient: {
        call: async (method, params) => {
          calls.push({ method, params });
          if (method === 'prompt.submit' && 'profile' in params) {
            throw new Error('Extra inputs are not permitted');
          }
          return { status: 'streaming', user_row_id: 77 };
        },
      },
    });
    const service = createTurnExecutionService(deps);
    await service.sendMessage('hello legacy');
    const submitCalls = calls.filter((c) => c.method === 'prompt.submit');
    assert.equal(submitCalls.length, 2);
    assert.equal(submitCalls[0].params.profile, 'e2e-local');
    assert.equal('profile' in submitCalls[1].params, false);
    assert.equal(state.isStreaming, true);
  }

  // 3. permission_denied / resume required triggers session.resume and retries prompt.submit with updated liveId & profile
  {
    const calls = [];
    let submitCount = 0;
    const { deps, state } = createMockTurnDeps({
      state: { profileName: 'e2e-local', sessions: [], activeSessionId: 'sess-1' },
      gatewayClient: {
        call: async (method, params) => {
          calls.push({ method, params });
          if (method === 'prompt.submit') {
            submitCount += 1;
            if (submitCount === 1) {
              const err = new Error('permission_denied');
              err.data = { field: 'subscription', detail: 'resume required' };
              throw err;
            }
            return { status: 'streaming', user_row_id: 91 };
          }
          if (method === 'session.resume') {
            return { session_id: 'live-resumed-2' };
          }
          return {};
        },
      },
    });
    const service = createTurnExecutionService(deps);
    await service.sendMessage('retry after resume');
    assert.equal(submitCount, 2);
    const resumeCall = calls.find((c) => c.method === 'session.resume');
    assert.ok(resumeCall);
    assert.equal(resumeCall.params.profile, 'e2e-local');
    const submitCalls = calls.filter((c) => c.method === 'prompt.submit');
    assert.equal(submitCalls[1].params.session_id, 'live-resumed-2');
    assert.equal(submitCalls[1].params.profile, 'e2e-local');
    assert.equal(state.activeLiveSessionId, 'live-resumed-2');
  }

  // 4. Armed rollback forwards profile to truncateAndSubmit
  {
    let capturedOpts = null;
    const { deps } = createMockTurnDeps({
      state: {
        profileName: 'e2e-local',
        sessions: [],
        activeSessionId: 'sess-1',
        rollbackArmed: {
          sessionId: 'sess-1',
          anchor: { kind: 'row', rowId: 12 },
          snapshot: [{ id: 'snap-1', role: 'user', content: 'old' }],
        },
      },
    });
    deps.getInteractiveService().truncateAndSubmit = async (_caller, opts) => {
      capturedOpts = opts;
      return { status: 'streaming', user_row_id: 88 };
    };
    const service = createTurnExecutionService(deps);
    await service.sendMessage('retry with profile');
    assert.ok(capturedOpts);
    assert.equal(capturedOpts.profile, 'e2e-local');
    assert.equal(capturedOpts.rowId, 12);
  }
});

test('resolveNewSessionProfile prefers skinProfile over default and falls back to first gateway profile', () => {
  assert.equal(
    resolveNewSessionProfile({
      stateProfileName: 'default',
      gatewaySkinProfile: 'e2e-local',
      gatewayProfiles: [{ name: 'e2e-local' }, { name: 'default' }],
    }),
    'e2e-local',
  );
  assert.equal(
    resolveNewSessionProfile({
      stateProfileName: 'default',
      gatewaySkinProfile: null,
      gatewayProfiles: [{ name: 'worker-a', gatewayId: 'gw-1' }],
      targetGatewayId: 'gw-1',
    }),
    'worker-a',
  );
  assert.equal(
    resolveNewSessionProfile({
      explicitProfile: 'custom-bot',
      stateProfileName: 'default',
      gatewaySkinProfile: 'e2e-local',
      gatewayProfiles: [{ name: 'e2e-local' }],
    }),
    'custom-bot',
  );
});
