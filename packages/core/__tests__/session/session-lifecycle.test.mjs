import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionLifecycleService, RpcErrorCode } from '../../dist/index.js';

test('deleteSession closes and interrupts before deleting each profile', async () => {
  const calls = [];
  const service = new SessionLifecycleService({
    rpc: { call: async (method, params) => { calls.push([method, params]); return {}; } },
    platformBridge: { httpProxy: async (request) => { calls.push(['REST', request]); return { ok: true }; } },
  });
  const outcome = await service.deleteSession('S', ['p1']);
  assert.deepEqual(calls.map(([method]) => method), ['session.close', 'session.interrupt', 'session.delete', 'REST']);
  assert.deepEqual(outcome, { status: 'deleted', pruneIds: ['S'], hiddenProfiles: [], failedProfiles: [] });
});

test('active rejection falls back to hidden and typed errors preserve partial failures', async () => {
  const calls = [];
  const service = new SessionLifecycleService({
    rpc: { call: async (method, params) => {
      calls.push([method, params]);
      if (method === 'session.delete' && params.profile === 'busy') throw { code: RpcErrorCode.ActiveSession };
      if (method === 'session.delete' && params.profile === 'broken') throw Object.assign(new Error('unexpected failure'), { code: 5000 });
      return {};
    } },
    platformBridge: { httpProxy: async ({ path }) => {
      if (path.includes('profile=broken')) throw new Error('REST deletion failed');
      return { ok: true };
    } },
  });
  const outcome = await service.deleteSession('S', ['busy', 'broken']);
  assert.deepEqual(outcome, { status: 'partial', pruneIds: ['S'], hiddenProfiles: ['busy'], failedProfiles: ['broken'] });
  assert.equal(calls.some(([method, params]) => method === 'session.set_hidden' && params.profile === 'broken'), false);
});

test('deleteSession closes and interrupts provided liveSessionId before deleting storedId', async () => {
  const calls = [];
  const service = new SessionLifecycleService({
    rpc: { call: async (method, params) => { calls.push([method, params]); return {}; } },
    platformBridge: { httpProxy: async (request) => { calls.push(['REST', request]); return { ok: true }; } },
  });
  const outcome = await service.deleteSession('stored-1', ['default'], { liveSessionId: 'live-99' });
  assert.deepEqual(
    calls.slice(0, 5).map(([method, params]) => [method, params.session_id]),
    [
      ['session.close', 'live-99'],
      ['session.interrupt', 'live-99'],
      ['session.close', 'stored-1'],
      ['session.interrupt', 'stored-1'],
      ['session.delete', 'stored-1'],
    ],
  );
  assert.deepEqual(outcome, { status: 'deleted', pruneIds: ['stored-1'], hiddenProfiles: [], failedProfiles: [] });
});

test('deleteSession discovers live id via session.active_list on 4023 and retries session.delete', async () => {
  const calls = [];
  let deleteAttempts = 0;
  let closedLive = false;
  const service = new SessionLifecycleService({
    rpc: {
      call: async (method, params) => {
        calls.push([method, params]);
        if (method === 'session.close' && params.session_id === 'live-post-reload') {
          closedLive = true;
          return { closed: true };
        }
        if (method === 'session.active_list') {
          return { sessions: [{ id: 'live-post-reload', session_key: 'stored-1' }] };
        }
        if (method === 'session.delete') {
          deleteAttempts += 1;
          if (!closedLive) {
            throw Object.assign(new Error('cannot delete an active session'), { code: RpcErrorCode.ActiveSession });
          }
          return { deleted: 'stored-1' };
        }
        return {};
      },
    },
    platformBridge: {
      httpProxy: async () => {
        throw new Error('HTTP 409');
      },
    },
  });
  const outcome = await service.deleteSession('stored-1', ['default']);
  assert.equal(deleteAttempts, 2);
  assert.equal(calls.some(([method, params]) => method === 'session.close' && params.session_id === 'live-post-reload'), true);
  assert.deepEqual(outcome, { status: 'deleted', pruneIds: ['stored-1'], hiddenProfiles: [], failedProfiles: [] });
});

test('deleteSession falls back to fenced mutation-snapshot DELETE when WS session.delete returns -32601 and bare REST returns 409', async () => {
  const restCalls = [];
  const service = new SessionLifecycleService({
    rpc: {
      call: async (method) => {
        if (method === 'session.delete') {
          throw Object.assign(new Error('unknown method: session.delete'), { code: -32601 });
        }
        return {};
      },
    },
    platformBridge: {
      httpProxy: async ({ method, path }) => {
        restCalls.push([method, path]);
        if (method === 'GET' && path === '/api/sessions/stored-1/mutation-snapshot?profile=default') {
          return { session_id: 'stored-1', exists: true, runtime_revision: 7, runtime_generation: 2 };
        }
        if (method === 'DELETE' && path.includes('request_id=') && path.includes('expected_revision=7') && path.includes('expected_generation=2')) {
          return { ok: true, deleted_ids: ['stored-1'] };
        }
        throw new Error('HTTP 409: client_upgrade_required');
      },
    },
  });
  const outcome = await service.deleteSession('stored-1', ['default']);
  assert.deepEqual(restCalls.map(([method]) => method), ['GET', 'DELETE']);
  assert.deepEqual(outcome, { status: 'deleted', pruneIds: ['stored-1'], hiddenProfiles: [], failedProfiles: [] });
});

test('deleteSession treats mutation-snapshot exists=false as idempotent delete success', async () => {
  const restCalls = [];
  const service = new SessionLifecycleService({
    rpc: {
      call: async (method) => {
        if (method === 'session.delete') {
          throw Object.assign(new Error('unknown method: session.delete'), { code: -32601 });
        }
        return {};
      },
    },
    platformBridge: {
      httpProxy: async ({ method, path }) => {
        restCalls.push([method, path]);
        if (method === 'GET' && path === '/api/sessions/stored-1/mutation-snapshot?profile=default') {
          return { session_id: 'stored-1', exists: false, runtime_revision: 0, runtime_generation: null };
        }
        throw new Error('HTTP 409: client_upgrade_required');
      },
    },
  });
  const outcome = await service.deleteSession('stored-1', ['default']);
  assert.deepEqual(restCalls.map(([method]) => method), ['GET']);
  assert.deepEqual(outcome, { status: 'deleted', pruneIds: ['stored-1'], hiddenProfiles: [], failedProfiles: [] });
});

test('deleteSession falls back from bare DELETE 409 to fenced mutation-snapshot DELETE on non--32601 RPC error', async () => {
  const restCalls = [];
  const service = new SessionLifecycleService({
    rpc: {
      call: async (method) => {
        if (method === 'session.delete') {
          throw Object.assign(new Error('unexpected failure'), { code: 5000 });
        }
        return {};
      },
    },
    platformBridge: {
      httpProxy: async ({ method, path }) => {
        restCalls.push([method, path]);
        if (method === 'GET' && path === '/api/sessions/stored-1/mutation-snapshot?profile=default') {
          return { session_id: 'stored-1', exists: true, runtime_revision: 3, runtime_generation: 1 };
        }
        if (method === 'DELETE' && path.includes('request_id=') && path.includes('expected_revision=3')) {
          return { ok: true, deleted_ids: ['stored-1'] };
        }
        throw new Error('HTTP 409: client_upgrade_required');
      },
    },
  });
  const outcome = await service.deleteSession('stored-1', ['default']);
  assert.deepEqual(restCalls.map(([method]) => method), ['DELETE', 'GET', 'DELETE']);
  assert.deepEqual(outcome, { status: 'deleted', pruneIds: ['stored-1'], hiddenProfiles: [], failedProfiles: [] });
});
