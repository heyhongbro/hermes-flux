/**
 * 桌面端设置中心工作目录树动作装配器单测
 * (packages/desktop/__tests__/unit/projectDirectoryActions.test.mjs)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createGatewayCapabilityStore } from '@hermes-flux/core';
import { createProjectDirectoryActions } from '../../dist/renderer/services/projectDirectoryActions.mjs';

function makeBaseState(overrides = {}) {
  return {
    gatewayUrl: 'https://remote.example.com:9119',
    gatewayConnected: true,
    profileName: 'research-bot',
    ...overrides,
  };
}

test('createProjectDirectoryActions: 远端网关转发 browse/create/rename 与 shell.exec Profile 路由', async () => {
  const rpcCalls = [];
  const proxyCalls = [];
  let localCreated = false;
  let localRenamed = false;

  const state = makeBaseState();
  const actions = createProjectDirectoryActions({
    getState: () => state,
    getGatewayClient: () => ({
      request: async (method, params) => {
        rpcCalls.push({ method, params });
        return { code: 0, stdout: '', stderr: '' };
      },
    }),
    getDesktopApi: () => ({
      httpProxy: async (opts) => {
        proxyCalls.push(opts);
        if (opts.path === '/api/fs/default-cwd') return { cwd: '/opt/data/workspace' };
        if (opts.path.startsWith('/api/files/mkdir')) return { ok: true, path: opts.body.path };
        return {
          path: '/opt/data',
          root: '/opt/data',
          locked_root: '/opt/data',
          entries: [{ name: 'workspace', path: '/opt/data/workspace', type: 'dir' }],
        };
      },
      createDirectory: async () => {
        localCreated = true;
        return { ok: true, path: 'C:/should-not-happen' };
      },
      renameDirectory: async () => {
        localRenamed = true;
        return { ok: true, path: 'C:/should-not-happen' };
      },
    }),
    getEffectiveUrl: (url) => `${url}/proxy-checked`,
    getFsRenameCapability: () => 'legacy',
  });

  const browseRes = await actions.onBrowseProjectDirectory('');
  assert.equal(browseRes.ok, true);
  assert.equal(browseRes.source, 'gateway_api');
  assert.equal(browseRes.canRename, true);
  assert.equal(proxyCalls[0].baseUrl, 'https://remote.example.com:9119/proxy-checked');
  assert.equal(proxyCalls[0].params.profile, 'research-bot');

  const createRes = await actions.onCreateProjectDirectory('/opt/data/workspace', 'new-repo', {
    source: 'local_fs',
    lockedRoot: '/opt/data',
  });
  assert.equal(localCreated, false, '非回环远端网关即使误传 local_fs 也不得写本机目录');
  assert.deepEqual(createRes, { ok: true, path: '/opt/data/workspace/new-repo' });

  const renameRes = await actions.onRenameProjectDirectory('/opt/data/workspace/old', 'next', {
    source: 'local_fs',
    lockedRoot: '/opt/data',
  });
  assert.equal(localRenamed, false, '非回环远端网关即使误传 local_fs 也不得重命名本机目录');
  assert.deepEqual(renameRes, { ok: true, path: '/opt/data/workspace/next' });
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].method, 'shell.exec');
  assert.equal(rpcCalls[0].params.profile, 'research-bot');
  assert.ok(rpcCalls[0].params.command.includes("mv -- '/opt/data/workspace/old' '/opt/data/workspace/next'"));
});

test('createProjectDirectoryActions: 断连态禁止组装 shell.exec 且回落 default profile', async () => {
  let rpcCalled = false;
  const state = makeBaseState({
    gatewayUrl: 'https://remote.example.com',
    gatewayConnected: false,
    profileName: '',
  });
  const actions = createProjectDirectoryActions({
    getState: () => state,
    getGatewayClient: () => ({
      request: async () => {
        rpcCalled = true;
        return { code: 0, stdout: '', stderr: '' };
      },
    }),
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u,
  });

  const browseErr = await actions.onBrowseProjectDirectory('');
  assert.equal(browseErr.ok, false);

  const renameErr = await actions.onRenameProjectDirectory('/opt/data/ws/a', 'b', {
    source: 'gateway_api',
    lockedRoot: '/opt/data',
  });
  assert.equal(rpcCalled, false, 'gatewayConnected=false 时严禁触发 shell.exec');
  assert.equal(renameErr.ok, false);

  // 重连但无 explicit profileName 时自动兜底 'default'
  state.gatewayConnected = true;
  let capturedProfile = '';
  const connectedActions = createProjectDirectoryActions({
    getState: () => state,
    getGatewayClient: () => ({
      request: async (_method, params) => {
        capturedProfile = params.profile;
        return { code: 0, stdout: '', stderr: '' };
      },
    }),
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u,
    getFsRenameCapability: () => 'legacy',
  });
  const renameOk = await connectedActions.onRenameProjectDirectory('/opt/data/ws/a', 'b', {
    source: 'gateway_api',
    lockedRoot: '/opt/data',
  });
  assert.deepEqual(renameOk, { ok: true, path: '/opt/data/ws/b' });
  assert.equal(capturedProfile, 'default');
});

test('createProjectDirectoryActions: slot-bound fencing aborts on slot replacement, client rebind, socketGen drift, and supports slot.restProxy + ticket forwarding', async () => {
  const store = createGatewayCapabilityStore();
  store.applyStatusSnapshot('gw-1', {
    verified: true,
    rawVersion: '1.1.2',
    fsRename: true,
    profile: 'work',
    clientInstanceId: 'cli-1',
    socketGeneration: 1,
  });

  const restCalls = [];
  const client1 = { request: async () => ({ code: 0, stdout: '', stderr: '' }) };
  let activeSlot = {
    gatewayId: 'gw-1',
    connected: true,
    client: client1,
    ticket: 'tk-slot',
    activeEndpointUrl: 'https://active.example',
    config: { id: 'gw-1', name: 'GW1', url: 'https://stale.example' },
    capabilityStore: store,
    restProxy: async (req) => {
      restCalls.push(req);
      return { ok: true, path: '/srv/ws/renamed' };
    },
  };

  // 1. restProxy fallback when desktopApi is absent + activeEndpointUrl + browse with slot.capabilityStore
  const restActions = createProjectDirectoryActions({
    getState: () => makeBaseState({ profileName: 'work' }),
    getSelectedGatewayId: () => 'gw-1',
    getTargetProfile: () => 'work',
    getGatewaySlot: () => activeSlot,
    getGatewayClient: () => client1,
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u,
  });
  const browseViaRest = await restActions.onBrowseProjectDirectory('');
  assert.equal(browseViaRest.ok, false);
  const beforeRenameRestCalls = restCalls.length;
  const renameViaRest = await restActions.onRenameProjectDirectory('/srv/ws/old', 'renamed');
  assert.deepEqual(renameViaRest, { ok: true, path: '/srv/ws/renamed' });
  assert.equal(restCalls.length, beforeRenameRestCalls + 1);
  assert.equal(restCalls[restCalls.length - 1].path, '/api/fs/rename');

  // 2. desktopApi.httpProxy forwards slot.ticket and activeEndpointUrl
  const forwarded = [];
  const ticketActions = createProjectDirectoryActions({
    getState: () => makeBaseState({ profileName: 'work' }),
    getSelectedGatewayId: () => 'gw-1',
    getTargetProfile: () => 'work',
    getGatewaySlot: () => activeSlot,
    getGatewayClient: () => client1,
    getDesktopApi: () => ({
      httpProxy: async (req) => {
        forwarded.push(req);
        return { ok: true, path: '/srv/ws/renamed-2' };
      },
    }),
    getEffectiveUrl: (u) => u,
  });
  const renameViaProxy = await ticketActions.onRenameProjectDirectory('/srv/ws/old', 'renamed-2');
  assert.deepEqual(renameViaProxy, { ok: true, path: '/srv/ws/renamed-2' });
  assert.equal(forwarded[0].baseUrl, 'https://active.example');
  assert.equal(forwarded[0].ticket, 'tk-slot');

  // 3. Slot replaced during ensureProfileFsRenameCapability -> GATEWAY_SWITCHED
  let slotRef = activeSlot;
  const replaceActions = createProjectDirectoryActions({
    getState: () => makeBaseState({ profileName: 'work' }),
    getSelectedGatewayId: () => 'gw-1',
    getTargetProfile: () => 'work',
    getGatewaySlot: () => slotRef,
    getGatewayClient: () => client1,
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u,
    ensureProfileFsRenameCapability: async () => {
      slotRef = { ...activeSlot };
      return 'supported';
    },
  });
  assert.equal((await replaceActions.onRenameProjectDirectory('/srv/ws/old', 'x')).error, 'GATEWAY_SWITCHED');

  // 4. Client rebound on same slot during ensureProfileFsRenameCapability -> GATEWAY_SWITCHED
  const rebindSlot = { ...activeSlot, client: client1 };
  const rebindActions = createProjectDirectoryActions({
    getState: () => makeBaseState({ profileName: 'work' }),
    getSelectedGatewayId: () => 'gw-1',
    getTargetProfile: () => 'work',
    getGatewaySlot: () => rebindSlot,
    getGatewayClient: () => rebindSlot.client,
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u,
    ensureProfileFsRenameCapability: async () => {
      rebindSlot.client = { request: async () => ({ code: 0 }) };
      return 'supported';
    },
  });
  assert.equal((await rebindActions.onRenameProjectDirectory('/srv/ws/old', 'x')).error, 'GATEWAY_SWITCHED');

  // 5. socketGeneration advanced during ensureProfileFsRenameCapability -> GATEWAY_SWITCHED
  const genActions = createProjectDirectoryActions({
    getState: () => makeBaseState({ profileName: 'work' }),
    getSelectedGatewayId: () => 'gw-1',
    getTargetProfile: () => 'work',
    getGatewaySlot: () => activeSlot,
    getGatewayClient: () => client1,
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u,
    ensureProfileFsRenameCapability: async () => {
      store.invalidateGateway('gw-1', 'ws-reconnect', {
        clientInstanceId: 'cli-1',
        socketGeneration: 2,
      });
      return 'supported';
    },
  });
  assert.equal((await genActions.onRenameProjectDirectory('/srv/ws/old', 'x')).error, 'GATEWAY_SWITCHED');

  // 6. Post-dispatch invalidation inside in-flight restProxy aborts returned result with GATEWAY_SWITCHED
  store.applyStatusSnapshot('gw-1', {
    verified: true,
    rawVersion: '1.1.2',
    fsRename: true,
    profile: 'work',
    clientInstanceId: 'cli-1',
    socketGeneration: 2,
  });
  const midFlightSlot = {
    ...activeSlot,
    restProxy: async () => {
      store.recordGatewayRestartCompleted('gw-1');
      return { ok: true, path: '/srv/ws/stale' };
    },
  };
  const midFlightActions = createProjectDirectoryActions({
    getState: () => makeBaseState({ profileName: 'work' }),
    getSelectedGatewayId: () => 'gw-1',
    getTargetProfile: () => 'work',
    getGatewaySlot: () => midFlightSlot,
    getGatewayClient: () => client1,
    getDesktopApi: () => undefined,
    getEffectiveUrl: (u) => u,
  });
  assert.equal((await midFlightActions.onRenameProjectDirectory('/srv/ws/old', 'x')).error, 'GATEWAY_SWITCHED');
});
