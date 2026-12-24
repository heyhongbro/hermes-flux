import test from 'node:test';
import assert from 'node:assert/strict';
import { HermesGatewayClient, SessionHandleRegistry } from '@hermes-flux/core';
import { createSessionOperationService } from '../../dist/renderer/services/sessionOperationService.mjs';
import { createActiveFocusChangeHandler, createModelCatalogFetcher } from '../../dist/renderer/gateway/multiGatewayCoordinator.mjs';

function scenario(info) {
  const calls = [];
  const state = {
    activeFocus: { type: 'session', gatewayId: 'a', sessionId: 'old' },
    activeSessionId: 'old', activeLiveSessionId: 'live-old', activeGatewayId: 'a', gatewayCount: 2,
    selectedModel: 'previous', currentProvider: 'old-provider', reasoningLevel: 'high',
    recentModels: [], modelCatalog: [], modelDetails: [], availableModels: [],
    profiles: [{ name: 'writer', gatewayId: 'a', model: 'wrong' }, { name: 'writer', gatewayId: 'b', model: 'pinned' }],
    sessions: [], messages: [], pendingSessionIds: [], projects: [], profileName: 'writer',
  };
  let count = 0;
  const client = { async call(method, params) {
    calls.push([method, params]);
    if (method === 'session.create') return { session_id: 'live-' + ++count, stored_session_id: 's-' + count, info };
    return {};
  } };
  const deps = {
    getState: () => state, getClientForGateway: gw => gw === 'b' ? client : null,
    getActiveStreamingStoredSessionId: () => null, sessionHandleRegistry: new SessionHandleRegistry(),
    sessionDrafts: new Map(), sessionMessagesCache: new Map(), t: key => key,
    ensureLiveSessionId: async () => state.activeLiveSessionId, getPromptInputValue: () => '',
    setPromptInputValue() {}, focusPromptInput() {}, render() {}, setTimedDockNotice: msg => { state.dockNotice = msg; },
    storage: { setItem() {} },
  };
  const service = createSessionOperationService(deps);
  return { state, calls, client, deps, service, create: () => service.createNewSession({ profile: 'writer', gatewayId: 'b' }) };
}

test('新任务不下发上一会话的模型。显示优先使用网关实际模型，再按网关和 Bot 取默认值', async () => {
  for (const [info, configured, expected, provider] of [
    [{ model: 'live', provider: 'server' }, true, 'live', 'server'],
    [undefined, true, 'pinned', ''],
    [{ model: '  ' }, false, '', ''],
    [{ model: 'gateway-fallback' }, false, 'gateway-fallback', ''],
  ]) {
    const { state, create, calls } = scenario(info);
    if (!configured) state.profiles[1].model = '';
    assert.equal(await create(), 's-1');
    assert.deepEqual(calls, [['session.create', { profile: 'writer', title: 'chat.defaultTaskTitle' }]]);
    assert.equal(state.selectedModel, expected);
    assert.equal(state.currentProvider, provider);
    assert.equal(state.sessions[0].model, expected);
    assert.deepEqual(state.recentModels, []);
  }
});

test('手动切换仅作用于当前 live 会话，再次新建仍使用 Bot 默认值', async () => {
  const { service, state, calls, create } = scenario();
  await create();
  await service.switchModel('manual', 'custom');
  assert.equal(state.selectedModel, 'manual');
  assert.equal(state.profiles[1].model, 'pinned');
  await create();
  assert.deepEqual(calls.map(c => c[0]), ['session.create', 'config.set', 'session.create']);
  assert.deepEqual(calls[1][1], { key: 'model', value: 'manual', session_id: 'live-1', scope: 'session' });
  assert.equal(state.selectedModel, 'pinned');
  assert.equal(state.currentProvider, '');
  assert.deepEqual(state.recentModels, ['manual']);
});

test('同网关的旧目录和后台刷新不能把会话选中的模型改回其他 Bot 或默认模型', async () => {
  const { state, service, create } = scenario({ model: 'live', provider: 'server' });
  const catalog = { ok: true, currentModel: 'default', currentProvider: 'another', entries: [], details: [], models: ['default'] };
  const fetch = createModelCatalogFetcher({
    getState: () => state, resolveActiveClient: () => ({ async getModelCatalog() { return catalog; } }),
    render() {}, t: key => key,
  });
  await create();
  await fetch();
  assert.deepEqual([state.selectedModel, state.currentProvider], ['live', 'server']);
  await service.switchModel('manual', 'custom');
  await fetch();
  assert.deepEqual([state.selectedModel, state.currentProvider], ['manual', 'custom']);
  const stale = fetch();
  state.profileName = 'different';
  state.availableModels = [];
  await stale;
  assert.deepEqual(state.availableModels, []);
});

function refreshCatalog(state, result) {
  const client = new HermesGatewayClient({ url: 'ws://127.0.0.1:1', autoConnect: false });
  client.setRestFallbackHandler(async () => result);
  return createModelCatalogFetcher({
    getState: () => state, resolveActiveClient: () => client,
    render() {}, t: key => key,
  })();
}

const emptyCatalog = { providers: [], model: '', provider: '' };
const providers = [{ slug: 'new', name: 'New', authenticated: true, models: ['restored'] }];

test('活动会话刷新时仅明确空目录且无当前模型才清除旧标签，不写回会话或 Bot', async () => {
  const { state, create, calls } = scenario({ model: 'live', provider: 'server' });
  await create();
  for (const partial of [{ model: 'bot' }, { providers }, { error: 'not authorized' }]) {
    await refreshCatalog(state, { ...emptyCatalog, ...partial });
    assert.deepEqual([state.selectedModel, state.currentProvider], ['live', 'server']);
  }
  state.dockNotice = 'old';
  state.modelCatalogHash = 'old';
  await refreshCatalog(state, emptyCatalog);
  assert.deepEqual([state.selectedModel, state.currentProvider, state.modelCatalogHash], ['', '', '']);
  assert.match(state.dockNotice, /未返回任何可用模型/);
  assert.deepEqual([state.availableModels, state.modelCatalog, state.modelDetails], [[], [], []]);
  assert.deepEqual([state.sessions[0].model, state.profiles[1].model], ['live', 'pinned']);
  assert.deepEqual(calls.map(([method]) => method), ['session.create']);
  await refreshCatalog(state, { providers, model: 'restored', provider: 'new' });
  assert.deepEqual([state.selectedModel, state.currentProvider], ['restored', 'new']);
  assert.equal(state.dockNotice, '');
});

test('空目录迟到时保留新会话、恢复结果和刷新期间的模型选择', async () => {
  for (const mode of ['new', 'resume', 'provider', 'manual', 'pending', 'otherPending']) {
    const { state, create, service, client } = scenario({ model: 'live', provider: 'server' });
    await create();
    const response = Promise.withResolvers();
    const write = Promise.withResolvers();
    const started = Promise.withResolvers();
    let switching;
    if (mode === 'pending' || mode === 'otherPending') {
      client.call = async () => { started.resolve(); return write.promise; };
      switching = service.switchModel('manual', 'user');
      await started.promise;
      if (mode === 'otherPending') {
        state.activeSessionId = 'other';
        state.selectedModel = 'stale';
      }
    }
    const loading = refreshCatalog(state, response.promise);
    if (mode === 'manual') await service.switchModel('live', 'user');
    if (mode === 'new') await create();
    if (mode === 'resume') state.selectedModel = 'resumed';
    if (mode === 'provider') state.currentProvider = 'restored-provider';
    if (mode !== 'otherPending') state.dockNotice = 'newer notice';
    const expected = {
      new: ['live', 'server'], resume: ['resumed', 'server'], provider: ['live', 'restored-provider'],
      manual: ['live', 'user'], pending: ['manual', 'user'], otherPending: ['', ''],
    };
    response.resolve(emptyCatalog);
    await loading;
    write.resolve({});
    if (switching) assert.equal(await switching, mode === 'pending');
    assert.deepEqual([state.selectedModel, state.currentProvider], expected[mode], mode);
    if (mode !== 'otherPending') assert.equal(state.dockNotice, 'newer notice', mode);
    assert.deepEqual(state.availableModels, []);
  }
});

test('同一会话刷新时出现更新的提示，空目录仍清除旧模型但保留提示', async () => {
  const { state, create } = scenario({ model: 'live', provider: 'server' });
  await create();
  const loading = refreshCatalog(state, emptyCatalog);
  state.dockNotice = 'newer notice';
  await loading;
  assert.deepEqual([state.selectedModel, state.currentProvider], ['', '']);
  assert.equal(state.dockNotice, 'newer notice');
});

test('目录失败和连接中断不会抹去当前会话的模型，也不能让切换误报成功', async () => {
  const { create, state, deps, service } = scenario({ model: 'active', provider: 'server' });
  await create();
  for (const client of [{ getModelCatalog: async () => ({ ok: false }) }, null]) {
    const fetch = createModelCatalogFetcher({ getState: () => state, resolveActiveClient: () => client, render() {}, t: k => k });
    await fetch();
    assert.deepEqual([state.selectedModel, state.currentProvider], ['active', 'server']);
    assert.deepEqual(state.availableModels, []);
  }
  deps.getClientForGateway = () => null;
  assert.equal(await service.switchModel('offline'), false);
  assert.equal(state.selectedModel, 'active');
});

test('切换 Bot 时清除旧目录，未指定默认模型不冒用首项，目录更新不阻塞创建', async () => {
  const { state, create, deps, service } = scenario();
  const pending = Promise.withResolvers();
  state.activeGatewayId = state.activeFocus.gatewayId = 'b';
  state.profileName = 'old';
  state.profiles[1].model = '';
  state.availableModels = ['old'];
  let loading;
  const resolveActiveClient = () => ({ getModelCatalog: () => pending.promise });
  const fetch = createModelCatalogFetcher({ getState: () => state, resolveActiveClient, render() {}, t: k => k });
  deps.onActiveFocusChanged = createActiveFocusChangeHandler({
    getState: () => state, resolveActiveClient, refreshActiveOfflineState() {}, prefetchSlashCatalog() {},
    fetchModelOptions: options => loading = fetch(options),
  });
  await create();
  assert.deepEqual(state.availableModels, []);
  assert.equal(state.selectedModel, '');
  pending.resolve({ ok: true, entries: [], details: [], models: ['first'], currentModel: '', currentProvider: '' });
  await loading;
  assert.equal(state.selectedModel, '');
  assert.deepEqual(state.availableModels, ['first']);
  assert.equal(await service.switchModel('first'), true);
});

test('迟到的模型选择不能覆盖最新选择，同名模型不同提供商也独立', async () => {
  for (const failed of [true, false]) {
    const { create, state, client, service } = scenario();
    await create();
    const first = Promise.withResolvers();
    const started = Promise.withResolvers();
    let count = 0;
    client.call = async () => {
      if (++count > 1) return {};
      started.resolve();
      return first.promise;
    };
    const old = service.switchModel('x', 'first');
    await started.promise;
    state.sessions = state.sessions.map(row => ({ ...row, title: 'renamed' }));
    const next = failed ? 'x' : 'y';
    await service.switchModel(next, 'second');
    if (failed) first.reject(new Error('stale'));
    else first.resolve({});
    await old;
    assert.equal(state.sessions[0].title, 'renamed');
    assert.deepEqual([state.selectedModel, state.currentProvider, state.sessions[0].model], [next, 'second', next]);
  }
});

test('请求确认时取消、断开或切走，不能在另一会话继续应用旧模型', async () => {
  for (const mode of ['cancel', 'ok', 'switch', 'pending', 'lost']) {
    const { create, state, client, deps, service } = scenario({ model: 'active', provider: 'server' });
    await create();
    const writes = [];
    client.call = async (_, params) => {
      writes.push(params);
      if (mode === 'switch') state.activeSessionId = 'other';
      return { confirm_required: !params.confirm_expensive_model };
    };
    deps.requestRpcConfirm = async () => mode === 'cancel' ? 'cancel' : 'confirm';
    if (mode === 'pending') deps.ensureLiveSessionId = async () => { state.activeSessionId = 'other'; return 'another'; };
    if (mode === 'lost') deps.ensureLiveSessionId = async () => '';
    assert.equal(await service.switchModel('active', 'another-provider'), mode === 'ok');
    assert.equal(writes.length, ['pending', 'lost'].includes(mode) ? 0 : mode === 'ok' ? 2 : 1);
    assert.ok(writes.every(p => p.scope === 'session' && p.session_id === 'live-1'));
    if (mode === 'cancel') assert.equal(state.currentProvider, 'server');
  }
});
