/**
 * learningRest DELETE /api/learning/node 序列化兼容性测试
 * (packages/desktop/__tests__/unit/learning-rest-compat.test.mjs)
 *
 * 验证 DELETE /api/learning/node 传递原始对象 { id, profile }（绝不预先 JSON.stringify），
 * 使 Desktop IPC (`gateway:http-proxy`) 与 Mobile Capacitor (`httpProxy`) 的单次
 * `JSON.stringify(options.body)` 产出精确单次编码的 JSON 对象体（含与不含 profile 分支）。
 * 真实双端 bridge 端到端单次编码校验同步位于 desktop/mobile gateway-status-auth-compat.test.mjs。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createLearningRest } from '../../dist/renderer/learningRest.mjs';

test('DELETE /api/learning/node passes raw object body (never pre-stringified) with and without profile', async () => {
  const proxyCalls = [];
  const rest = createLearningRest({
    baseUrl: () => 'http://127.0.0.1:8642',
    ticket: () => 'tk-learn',
    proxy: async (opts) => {
      proxyCalls.push(opts);
      return { ok: true };
    },
  });

  // 1. With non-empty profile (trimmed)
  const resWithProfile = await rest.deleteNode('  arch  ', 'memory:node-1');
  assert.deepEqual(resWithProfile, { ok: true, message: undefined });
  assert.equal(proxyCalls.length, 1);
  assert.equal(proxyCalls[0].method, 'DELETE');
  assert.equal(proxyCalls[0].path, '/api/learning/node');
  assert.deepEqual(proxyCalls[0].params, { profile: 'arch', id: 'memory:node-1' });
  assert.equal(typeof proxyCalls[0].body, 'object');
  assert.notEqual(typeof proxyCalls[0].body, 'string');
  assert.deepEqual(proxyCalls[0].body, { id: 'memory:node-1', profile: 'arch' });
  const encodedWithProfile = JSON.stringify(proxyCalls[0].body);
  assert.deepEqual(JSON.parse(encodedWithProfile), { id: 'memory:node-1', profile: 'arch' });

  // 2. Empty / whitespace / missing profile omits profile from both params and body
  for (const blankProfile of ['', '   ', undefined]) {
    const resNoProfile = await rest.deleteNode(blankProfile, 'skill:node-2');
    assert.deepEqual(resNoProfile, { ok: true, message: undefined });
    const call = proxyCalls.at(-1);
    assert.equal(call.method, 'DELETE');
    assert.equal(call.path, '/api/learning/node');
    assert.deepEqual(call.params, { id: 'skill:node-2' });
    assert.equal(typeof call.body, 'object');
    assert.deepEqual(call.body, { id: 'skill:node-2' });
    assert.equal('profile' in call.body, false);
    const encodedNoProfile = JSON.stringify(call.body);
    assert.deepEqual(JSON.parse(encodedNoProfile), { id: 'skill:node-2' });
  }
});
