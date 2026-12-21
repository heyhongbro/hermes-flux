import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionOperationService } from '../../dist/renderer/services/sessionOperationService.mjs';

test('按提供商和目录档位发送 medium，过期档位回退默认', async () => {
  const state = { recentModels: [] };
  const rpcCalls = [];
  const deps = {
    getState: () => state,
    getGatewayClient: () => ({ call: async (method, params) => rpcCalls.push({ method, params }) }),
    ensureLiveSessionId: async () => 'live',
    storage: { setItem() {} },
    render() {},
  };
  state.activeSessionId = 'sess-1';
  state.activeFocus = { type: 'bot', botName: 'default' };
  state.currentProvider = 'b';
  state.selectedModel = 'shared';
  state.modelCatalog = ['a', 'b'].map(providerSlug => ({
    providerSlug, id: 'shared', capabilities: { reasoning: true, reasoning_efforts: providerSlug === 'a' ? ['max'] : ['medium'] },
  }));
  const service = createSessionOperationService(deps);
  await service.switchReasoning('medium');
  assert.deepEqual(rpcCalls.at(-1), { method: 'config.set', params: { key: 'reasoning', value: 'medium', session_id: 'live' } });
  await service.switchReasoning('max');
  assert.equal(rpcCalls.at(-1).params.value, 'default');
  assert.equal(state.modelReasoningMap['b::shared'], 'default');
  state.currentProvider = 'unknown';
  await service.switchReasoning('low');
  assert.equal(rpcCalls.at(-1).params.value, 'low');
  state.activeSessionId = '';
  await service.switchModel('shared');
  assert.equal(state.currentProvider, 'a');
  await service.switchModel('shared', 'b');
  assert.equal(state.currentProvider, 'b');
  state.modelReasoningMap['b::shared'] = 'high';
  await service.switchModel('shared', 'b');
  assert.equal(state.reasoningLevel, 'default');
  await service.switchModel('shared', 'c');
  assert.equal(state.currentProvider, 'c');
  assert.equal(state.reasoningLevel, 'default');
});
