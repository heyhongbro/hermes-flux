/**
 * Subtask 1B Deliverable 3: Safe Remote File Rename (POST /api/fs/rename) Boundary
 * Strict separation of supported / 501->denied / denied / pending / unknown vs verified legacy.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../dist/index.js';

test('renameProjectDirectory: supported calls POST /api/fs/rename with { path, name } and never calls execShell', async () => {
  const proxyCalls = [];
  let shellCalled = 0;

  const res = await core.renameProjectDirectory('/opt/data/workspace/old-dir', 'new-dir', {
    gatewayUrl: 'https://gw.example.com:9119',
    profile: 'research-bot',
    lockedRoot: '/opt/data',
    fsRenameCapability: 'supported',
    platformBridge: {
      httpProxy: async (opts) => {
        proxyCalls.push(opts);
        return { ok: true, path: '/opt/data/workspace/new-dir' };
      },
    },
    execShell: async () => {
      shellCalled += 1;
      return { code: 0, stdout: '', stderr: '' };
    },
  });

  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.path, '/opt/data/workspace/new-dir');
  assert.equal(shellCalled, 0, 'supported native /api/fs/rename must never call shell.exec');
  assert.equal(proxyCalls.length, 1);
  assert.equal(proxyCalls[0].method, 'POST');
  assert.equal(proxyCalls[0].path, '/api/fs/rename');
  assert.deepEqual(proxyCalls[0].params, { profile: 'research-bot' });
  assert.deepEqual(proxyCalls[0].body, {
    path: '/opt/data/workspace/old-dir',
    name: 'new-dir',
  });
});

test('renameProjectDirectory: HTTP 501 (atomic_rename_unsupported / rename_backend_unsupported) marks profile denied and NEVER falls back to shell.exec', async () => {
  for (const errPayload of [
    { status: 501, code: 'atomic_rename_unsupported', detail: 'Atomic rename is not supported on this filesystem' },
    new Error('HTTP 501: {"code":"rename_backend_unsupported","detail":"Filesystem rename is not supported for terminal backend \'docker\'"}'),
  ]) {
    let shellCalled = 0;
    const updates = [];

    const res = await core.renameProjectDirectory('/opt/data/workspace/a', 'b', {
      gatewayUrl: 'https://gw.example.com:9119',
      profile: 'ssh-bot',
      lockedRoot: '/opt/data',
      fsRenameCapability: 'supported',
      onFsRenameCapabilityUpdate: (nextState, reason) => {
        updates.push({ nextState, reason });
      },
      platformBridge: {
        httpProxy: async () => {
          throw errPayload;
        },
      },
      execShell: async () => {
        shellCalled += 1;
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'FS_RENAME_DENIED');
      assert.equal(res.capabilityReason, 'backend-disabled');
    }
    assert.equal(shellCalled, 0, 'HTTP 501 must NEVER fall back to shell.exec');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].nextState, 'denied');
  }
});

test('renameProjectDirectory: denied, pending, and unknown (or omitted) NEVER fall back to shell.exec', async () => {
  for (const [capState, expectedCode, expectedReason] of [
    ['denied', 'FS_RENAME_DENIED', 'backend-disabled'],
    ['pending', 'FS_RENAME_PENDING', 'backend-disabled'],
    ['unknown', 'FS_RENAME_UNKNOWN', 'auth-or-unknown'],
    [undefined, 'FS_RENAME_UNKNOWN', 'auth-or-unknown'],
  ]) {
    let proxyCalled = 0;
    let shellCalled = 0;

    const res = await core.renameProjectDirectory('/opt/data/workspace/old', 'next', {
      gatewayUrl: 'https://gw.example.com:9119',
      profile: 'default',
      lockedRoot: '/opt/data',
      ...(capState !== undefined ? { fsRenameCapability: capState } : {}),
      platformBridge: {
        httpProxy: async () => {
          proxyCalled += 1;
          return { ok: true, path: '/opt/data/workspace/next' };
        },
      },
      execShell: async () => {
        shellCalled += 1;
        return { code: 0, stdout: '', stderr: '' };
      },
    });

    assert.equal(res.ok, false, `state=${String(capState)} must fail safely`);
    if (!res.ok) {
      assert.equal(res.code, expectedCode, `state=${String(capState)} code mismatch`);
      assert.equal(res.capabilityReason, expectedReason, `state=${String(capState)} reason mismatch`);
    }
    assert.equal(proxyCalled, 0, `state=${String(capState)} must not call /api/fs/rename`);
    assert.equal(shellCalled, 0, `state=${String(capState)} must NEVER fall back to shell.exec`);
  }
});

test('renameProjectDirectory: verified legacy (v0.22.5) preserves shell.exec fallback with zero regression', async () => {
  const shellCommands = [];
  const res = await core.renameProjectDirectory('/opt/data/workspace/old', 'next', {
    gatewayUrl: 'https://gw.example.com:9119',
    profile: 'default',
    lockedRoot: '/opt/data',
    fsRenameCapability: 'legacy',
    execShell: async (command, profile) => {
      shellCommands.push({ command, profile });
      return { code: 0, stdout: '', stderr: '' };
    },
  });

  assert.deepEqual(res, { ok: true, path: '/opt/data/workspace/next' });
  assert.equal(shellCommands.length, 1);
  assert.equal(shellCommands[0].profile, 'default');
  assert.ok(shellCommands[0].command.includes("mv -- '/opt/data/workspace/old' '/opt/data/workspace/next'"));
});

test('renameProjectDirectory: HTTP 401/403 and 409 on supported do not mark denied or fall back to shell.exec', async () => {
  let updates = 0;
  let shellCalled = 0;

  const authErr = await core.renameProjectDirectory('/opt/data/workspace/old', 'next', {
    gatewayUrl: 'https://gw.example.com:9119',
    profile: 'default',
    lockedRoot: '/opt/data',
    fsRenameCapability: 'supported',
    onFsRenameCapabilityUpdate: () => {
      updates += 1;
    },
    platformBridge: {
      httpProxy: async () => {
        throw new Error('HTTP 401: Unauthorized');
      },
    },
    execShell: async () => {
      shellCalled += 1;
      return { code: 0 };
    },
  });
  assert.equal(authErr.ok, false);
  if (!authErr.ok) {
    assert.equal(authErr.capabilityReason, 'auth-or-unknown');
  }
  assert.equal(updates, 0);
  assert.equal(shellCalled, 0);

  const conflictErr = await core.renameProjectDirectory('/opt/data/workspace/old', 'existing', {
    gatewayUrl: 'https://gw.example.com:9119',
    profile: 'default',
    lockedRoot: '/opt/data',
    fsRenameCapability: 'supported',
    onFsRenameCapabilityUpdate: () => {
      updates += 1;
    },
    platformBridge: {
      httpProxy: async () => {
        throw new Error('HTTP 409: Target already exists');
      },
    },
    execShell: async () => {
      shellCalled += 1;
      return { code: 0 };
    },
  });
  assert.equal(conflictErr.ok, false);
  if (!conflictErr.ok) {
    assert.equal(conflictErr.error, 'TARGET_EXISTS');
  }
  assert.equal(updates, 0);
  assert.equal(shellCalled, 0);
});
