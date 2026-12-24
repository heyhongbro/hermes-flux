import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionLifecycleService, RpcErrorCode } from '../../dist/index.js';

test('owned session without a live handle deletes directly, and a confirmed missing record needs no REST', async () => {
  for (const missing of [false, true]) {
    const calls = [];
    const service = new SessionLifecycleService({
      rpc: { async call(method, params) {
        calls.push([method, params]);
        if (missing) throw { code: RpcErrorCode.SessionMissing };
        return { deleted: 'stored' };
      } },
      restFallback: async path => calls.push(['REST', path]),
    });
    const outcome = await service.deleteSession('stored', { profile: 'owner' });
    assert.equal(outcome.status, 'deleted');
    assert.deepEqual(outcome.pruneIds, ['stored']);
    assert.deepEqual(calls, [['session.delete', { session_id: 'stored', profile: 'owner' }]]);
  }
});

test('owned session keeps the active handle guard and retries only the matching live id', async () => {
  for (const retry of ['deleted', 'missing', 'busy']) {
    const calls = [];
    let attempts = 0;
    const service = new SessionLifecycleService({ rpc: { async call(method, params) {
      calls.push([method, params.session_id, params.profile]);
      if (method === 'session.active_list') return { sessions: [{ id: 'live', session_key: 's' }, { id: 'other' }] };
      if (method === 'session.close') return { closed: true };
      if (method === 'session.delete') {
        if (++attempts === 1 || retry === 'busy') throw { code: RpcErrorCode.ActiveSession };
        if (retry === 'missing') throw { code: RpcErrorCode.SessionMissing };
      }
      return {};
    } } });
    const outcome = await service.deleteSession('s', { profile: 'owner' });
    assert.equal(outcome.status, 'deleted');
    assert.deepEqual(outcome.hiddenProfiles, retry === 'busy' ? ['owner'] : []);
    assert.deepEqual(calls, [
      ['session.delete', 's', 'owner'], ['session.active_list', undefined, 'owner'],
      ['session.close', 'live', 'owner'], ['session.delete', 's', 'owner'],
      ...(retry === 'busy' ? [['session.set_hidden', 's', 'owner']] : []),
    ]);
  }
});

test('a failed close and missing stored row cannot prove the live session was discarded', async () => {
  const calls = [];
  const service = new SessionLifecycleService({ restFallback: async path => calls.push(['REST', path]), rpc: { async call(method, params) {
    calls.push([method, params.session_id]);
    if (method === 'session.close') throw new Error('connection lost');
    if (method === 'session.delete') throw { code: RpcErrorCode.SessionMissing };
    return {};
  } } });
  const outcome = await service.deleteSession('stored', { profile: 'owner' }, { liveSessionId: 'live' });
  assert.equal(outcome.status, 'failed');
  assert.deepEqual(outcome.pruneIds, []);
  assert.deepEqual(calls, [['session.close', 'live'], ['session.interrupt', 'live'], ['session.delete', 'stored']]);
});

test('a retry preserves failures when one or all matching handles failed to close or deletion was refused', async () => {
  for (const [ids, retryCode] of [
    [['live'], RpcErrorCode.SessionMissing],
    [['live', 'second'], RpcErrorCode.SessionMissing],
    [['second'], 403],
  ]) {
    const calls = [];
    let attempts = 0;
    const service = new SessionLifecycleService({
      rpc: { async call(method, params) {
        calls.push([method, params.session_id]);
        if (method === 'session.active_list') return { sessions: ids.map(id => ({ id, session_key: 's' })) };
        if (method === 'session.delete') throw { code: ++attempts === 1 ? RpcErrorCode.ActiveSession : retryCode };
        if (params.session_id === 'live') throw new Error('transport failed');
        return { closed: true };
      } },
      restFallback: async path => calls.push(['REST', path]),
    });
    const outcome = await service.deleteSession('s', { profile: 'owner' });
    assert.equal(outcome.status, 'failed');
    assert.deepEqual(outcome.failedProfiles, ['owner']);
    assert.deepEqual(outcome.pruneIds, []);
    assert.match(outcome.errorDetail, new RegExp(String(retryCode)));
    assert.equal(attempts, 2);
    assert.deepEqual(calls.filter(([m]) => m === 'session.close').map(([,id]) => id), ids);
    assert.ok(!calls.some(([m]) => m === 'session.set_hidden' || m === 'REST'));
  }
});

test('a fresh close acknowledgement supersedes only its own previous failure', async () => {
  for (const live of ['live', 'other']) {
    let attempts = 0;
    let closes = 0;
    const service = new SessionLifecycleService({ rpc: { async call(method) {
      if (method === 'session.close') return { closed: ++closes === 2 };
      if (method === 'session.delete') throw { code: ++attempts === 1 ? 4023 : 4007 };
      if (method === 'session.active_list') return { sessions: [{ id: live, session_key: 's' }] };
      return {};
    } } });
    const outcome = await service.deleteSession('s', { profile: 'owner' }, { liveSessionId: 'live' });
    assert.equal(outcome.status, live === 'live' ? 'deleted' : 'failed');
    assert.equal(closes, 2);
  }
});

test('legacy profile scan isolates unconfirmed handles between owners', async () => {
  const service = new SessionLifecycleService({
    rpc: { async call(method) {
      if (method === 'session.delete') throw { code: -32601 };
      if (method === 'session.active_list') return { sessions: [{ id: 'live', session_key: 's' }] };
      return { closed: false };
    } },
    restFallback: async path => {
      if (path.endsWith('profile=x')) throw new Error('HTTP 409: session_busy');
      return { exists: false };
    },
  });
  const outcome = await service.deleteSession('s', ['x', 'y']);
  assert.deepEqual(outcome.failedProfiles, ['x']);
  assert.equal(outcome.status, 'partial');
});

test('a missing mutation snapshot cannot discard a still-open live session', async () => {
  const service = new SessionLifecycleService({
    rpc: { async call(method) {
      if (method === 'session.delete') throw { code: -32601 };
      return { closed: false };
    } },
    restFallback: async () => ({ exists: false }),
  });
  const outcome = await service.deleteSession('s', { profile: 'owner' }, { liveSessionId: 'live' });
  assert.equal(outcome.status, 'failed');
  assert.deepEqual(outcome.pruneIds, []);
});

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
