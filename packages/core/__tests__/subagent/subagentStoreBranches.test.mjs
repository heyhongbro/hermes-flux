import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SubagentStore,
  extractDelegationsFromMessages,
  mergeSubagentRecord,
  reconcileSubagentRecords,
} from '../../dist/subagent/subagentStore.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('SubagentStore: 多网关隔离、orphan 晋升、getRunningCount(gw)、clearSession 与 clearGateway/clearAll 边界', async () => {
  const store = new SubagentStore(50);

  // 1. 孤立任务（无 parentSessionId）-> 后续 upsertTask 补齐 parentSessionId 时从 orphanKey 迁出
  store.upsertTask({
    subagentId: 'orphan-1',
    gatewayId: 'gw1',
    status: 'running',
    goal: 'Orphan task',
  });
  assert.equal(store.getTask('orphan-1')?.parentSessionId, '');
  assert.equal(store.getTask('orphan-1', 'gw1')?.goal, 'Orphan task');
  // gatewayId 省略时先查 default（未命中），再遍历所有 task（覆盖 findTaskEntry 循环不命中与命中）
  store.upsertTask({ subagentId: 'other-gw2', gatewayId: 'gw2', parentSessionId: 's-gw2', status: 'queued', goal: 'GW2' });
  assert.equal(store.getTask('other-gw2')?.gatewayId, 'gw2');
  assert.equal(store.getTask('nonexistent-id'), undefined);

  store.upsertTask({
    subagentId: 'orphan-1',
    gatewayId: 'gw1',
    parentSessionId: 's-gw1',
    status: 'running',
  });
  assert.equal(store.getTasksBySession('s-gw1', 'gw1').length, 1);

  // 2. getRunningCount(gatewayId) 过滤不同网关
  assert.equal(store.getRunningCount('gw1'), 1);
  assert.equal(store.getRunningCount('gw2'), 1);
  assert.equal(store.getRunningCount(), 2);

  // 3. applyListSyncError 空错误消息兜底 & 空 sessionId 忽略
  store.applyListSyncError('', 'ignored');
  store.applyListSyncError('s-gw1', '', 'gw1');
  assert.equal(store.getListSyncError('s-gw1', 'gw1'), 'subagent.list failed');

  // 4. reconcileFromSpawnTree 带 gatewayId 与不带 gatewayId
  const treeTasks = store.reconcileFromSpawnTree(
    's-gw1',
    [{ subagent_id: 'tree-gw1', goal: 'From tree', status: 'completed' }],
    'gw1',
  );
  assert.equal(treeTasks.some((t) => t.subagentId === 'tree-gw1' && t.gatewayId === 'gw1'), true);
  store.reconcileFromSpawnTree('s-def', [{ subagent_id: 'tree-def', goal: 'Default tree', status: 'completed' }]);
  assert.equal(store.getTask('tree-def', 'default')?.goal, 'Default tree');

  // 5. steerSubagent / interruptSubagent 不存在任务、缺 sessionId、不传 options.gatewayId、clearGateway 竞态
  assert.deepEqual(
    await store.steerSubagent('missing-sub', 'hi', { async request() { return {}; } }),
    { ok: false, error: 'Subagent task not found: missing-sub' },
  );
  assert.deepEqual(
    await store.interruptSubagent('missing-sub', { async request() { return {}; } }),
    { ok: false, reason: 'not_found' },
  );

  // 任务无 parentSessionId
  store.upsertTask({ subagentId: 'no-sess-task', gatewayId: 'gw1', status: 'running', goal: 'No parent' });
  assert.deepEqual(
    await store.steerSubagent('no-sess-task', 'hi', { async request() { return {}; } }),
    { ok: false, error: 'Subagent session not found: no-sess-task' },
  );
  assert.deepEqual(
    await store.interruptSubagent('no-sess-task', { async request() { return {}; } }),
    { ok: false, reason: 'not_found' },
  );

  // steer/interrupt 无 gatewayId 选项（命中 gw1）与无 task.gatewayId
  store.upsertTask({ subagentId: 'def-live', parentSessionId: 's-def', status: 'running', goal: 'Def live' });
  const steerDefRes = await store.steerSubagent(
    'def-live',
    'go faster',
    { async request() { return { accepted: true, status: 'queued', text: 'go faster' }; } },
  );
  assert.equal(steerDefRes.ok, true);
  assert.equal(steerDefRes.status, 'queued');

  const intDefRes = await store.interruptSubagent(
    'def-live',
    { async request() { return { found: true }; } },
  );
  assert.deepEqual(intDefRes, { ok: true });

  // clearGateway 在途使 steer / interrupt / tail 命中 gatewayClearEpoch 过期分支
  store.upsertTask({ subagentId: 'race-gw1', gatewayId: 'gw1', parentSessionId: 's-gw1', status: 'running', goal: 'Race' });
  const steerGate = createDeferred();
  const pendingSteer = store.steerSubagent('race-gw1', 'steer-msg', { request: () => steerGate.promise }, { gatewayId: 'gw1' });
  const intGate = createDeferred();
  store.upsertTask({ subagentId: 'race-gw1-int', gatewayId: 'gw1', parentSessionId: 's-gw1', status: 'running', goal: 'RaceInt' });
  const pendingInt = store.interruptSubagent('race-gw1-int', { request: () => intGate.promise }, { gatewayId: 'gw1' });
  // 设置 transcriptUnsupported 与 pendingInterrupts 跨网关项，以及 activeTailTarget，验证 clearGateway 精准过滤
  store.upsertTask({ subagentId: 'unsup-gw1', gatewayId: 'gw1', parentSessionId: 's-gw1', status: 'running', goal: 'U1' });
  store.upsertTask({ subagentId: 'unsup-gw2', gatewayId: 'gw2', parentSessionId: 's-gw2', status: 'running', goal: 'U2' });
  const err32601 = Object.assign(new Error('Method not found'), { code: -32601 });
  await store.loadSubagentTranscript({
    subagentId: 'unsup-gw1',
    storedSessionId: 's-gw1',
    gatewayId: 'gw1',
    bridge: { async request() { throw err32601; } },
  });
  await store.loadSubagentTranscript({
    subagentId: 'unsup-gw2',
    storedSessionId: 's-gw2',
    gatewayId: 'gw2',
    bridge: { async request() { throw err32601; } },
  });
  store.setActiveTailTarget('race-gw1', 'gw1');

  store.clearGateway('gw1');
  assert.equal(store.getActiveTailTarget(), null);
  steerGate.resolve({ accepted: true, status: 'queued', text: 'late' });
  intGate.resolve({ found: true });
  assert.deepEqual(await pendingSteer, { ok: false, error: 'Subagent store cleared' });
  assert.deepEqual(await pendingInt, { ok: false, reason: 'not_found' });
  // gw2 的 transcriptUnsupported 未被 gw1 clearGateway 清理
  assert.equal(store.getTranscriptState('unsup-gw2', 'gw2').transcriptUnsupported, true);

  // 6. loadSubagentTranscript 未找到任务且不传 gatewayId + loadSubagentTail 无 parentSessionId
  const missingTs = await store.loadSubagentTranscript({
    subagentId: 'totally-missing',
    storedSessionId: 's-def',
    bridge: { async request() { return { rows: [], available: true, running: false }; } },
  });
  assert.equal(missingTs.status, 'ready');
  store.upsertTask({ subagentId: 'no-sess-after-clear', gatewayId: 'gw1', status: 'running', goal: 'No parent' });
  await store.loadSubagentTail('no-sess-after-clear', { async request() { return { text: 'tail line' }; } });
  assert.equal(store.getLogs('no-sess-after-clear', 'gw1').length, 1);

  // 7. syncSessionSubagents 带 gatewayId 写入 task.gatewayId
  await store.syncSessionSubagents(
    's-gw2',
    {
      async request() {
        return { subagents: [{ subagent_id: 'synced-gw2', goal: 'Synced', status: 'running' }] };
      },
    },
    { gatewayId: 'gw2' },
  );
  assert.equal(store.getTask('synced-gw2', 'gw2')?.gatewayId, 'gw2');

  // 8. migrateSubagentId: transcriptStates / lastTailSnapshotText / activeTailTarget 迁徙与已有 target 保护
  store.applyEventUpdate(
    {
      type: 'subagent-update',
      sessionId: 's-mig',
      subagentId: 'deleg:mig:0',
      delegationId: 'mig',
      taskIndex: 0,
      goal: 'Migrate me',
      lifecycleStatus: 'running',
      phaseHint: 'running',
      timestamp: 1000,
    },
    'gw1',
  );
  await store.loadSubagentTranscript({
    subagentId: 'deleg:mig:0',
    storedSessionId: 's-mig',
    gatewayId: 'gw1',
    bridge: { async request() { return { rows: [], available: false, running: true }; } },
  });
  await store.loadSubagentTail(
    'deleg:mig:0',
    { async request() { return { text: 'snap-early' }; } },
    100,
    { gatewayId: 'gw1', sessionId: 's-mig' },
  );
  store.setActiveTailTarget('deleg:mig:0', 'gw1');
  store.upsertTask({
    subagentId: 'real-mig',
    gatewayId: 'gw1',
    parentSessionId: 's-mig',
    delegationId: 'mig',
    taskIndex: 0,
    goal: 'Migrate me',
    status: 'running',
  });
  assert.equal(store.getActiveTailTarget(), 'real-mig');
  assert.equal(store.getTranscriptState('real-mig', 'gw1').status, 'degraded_tail');
  assert.equal(store.getLogs('real-mig', 'gw1')[0]?.text, 'snap-early');

  // 目标键已有 transcriptStates 与 lastTailSnapshotText 时不覆盖目标键
  store.applyEventUpdate(
    {
      type: 'subagent-update',
      sessionId: 's-mig2',
      subagentId: 'deleg:mig2:0',
      delegationId: 'mig2',
      taskIndex: 0,
      goal: 'Migrate keep target',
      lifecycleStatus: 'running',
      phaseHint: 'running',
      timestamp: 1000,
    },
    'gw1',
  );
  await store.loadSubagentTranscript({
    subagentId: 'deleg:mig2:0',
    storedSessionId: 's-mig2',
    gatewayId: 'gw1',
    bridge: { async request() { return { rows: [], available: false, running: true }; } },
  });
  await store.loadSubagentTail(
    'deleg:mig2:0',
    { async request() { return { text: 'old-snap' }; } },
    100,
    { gatewayId: 'gw1', sessionId: 's-mig2' },
  );
  await store.loadSubagentTranscript({
    subagentId: 'real-mig2',
    storedSessionId: 's-mig2',
    gatewayId: 'gw1',
    bridge: { async request() { return { rows: [{ row_id: 9, role: 'assistant', content: 'target wins' }], available: true, running: false }; } },
  });
  await store.loadSubagentTail(
    'real-mig2',
    { async request() { return { text: 'target-snap' }; } },
    100,
    { gatewayId: 'gw1', sessionId: 's-mig2' },
  );
  store.upsertTask({
    subagentId: 'real-mig2',
    gatewayId: 'gw1',
    parentSessionId: 's-mig2',
    delegationId: 'mig2',
    taskIndex: 0,
    goal: 'Migrate keep target',
    status: 'running',
  });
  assert.equal(store.getTranscriptState('real-mig2', 'gw1').rows[0]?.content, 'target wins');

  // 9. clearSession：指定 gatewayId 与不指定 gatewayId（跨网关同 sessionId）+ 空 sessionId 无删除
  store.upsertTask({ subagentId: 'cs-gw1', gatewayId: 'gw1', parentSessionId: 's-clear', status: 'running', goal: 'C1' });
  store.upsertTask({ subagentId: 'cs-gw2', gatewayId: 'gw2', parentSessionId: 's-clear', status: 'running', goal: 'C2' });
  store.upsertTask({ subagentId: 'cs-other', gatewayId: 'gw2', parentSessionId: 's-other', status: 'running', goal: 'C3' });
  store.setActiveTailTarget('cs-gw1', 'gw1');
  store.clearSession('s-clear', 'gw1');
  assert.equal(store.getActiveTailTarget(), null);
  assert.equal(store.getTasksBySession('s-clear', 'gw1').length, 0);
  assert.equal(store.getTasksBySession('s-clear', 'gw2').length, 1);

  // 不传 gatewayId 清除 s-clear 剩余所有网关记录（含别名清理），并验证 s-other 不受影响
  store.clearSession('s-clear');
  assert.equal(store.getTasksBySession('s-clear').length, 0);
  assert.equal(store.getTasksBySession('s-other', 'gw2').length, 1);
  // 空会话 clearSession 不报错也不触发 notify
  let notifyCount = 0;
  const unsub = store.subscribe(() => { notifyCount += 1; });
  store.clearSession('nonexistent-session');
  assert.equal(notifyCount, 0);
  unsub();

  // 10. clearAll：覆盖 gatewayClearEpochs 非空迭代、仅有 activeTailTarget 时 hadState 为 true、以及全空时 hadState 为 false
  store.clearAll();
  assert.equal(store.getRunningCount(), 0);
  store.setActiveTailTarget('only-tail', 'gw1');
  store.clearAll();
  assert.equal(store.getActiveTailTarget(), null);
  let emptyNotify = 0;
  store.subscribe(() => { emptyNotify += 1; });
  store.clearAll();
  assert.equal(emptyNotify, 0);
});

test('subagentReconcile: mergeSubagentRecord 优先级回退、空串合并、aliasMap 归一化与消歧分支', () => {
  // 1. mergeUniqueStrings 空串过滤、一侧缺失、全空串返回 undefined
  const baseTask = {
    subagentId: 'r-1',
    parentSessionId: 's1',
    goal: 'Base Goal',
    lifecycleStatus: 'running',
    phaseHint: 'tool',
    source: 'live_event',
    toolCount: 3,
    lastTool: 'read_file',
    toolNames: [''],
    filesRead: undefined,
    filesWritten: ['w1.ts'],
    transcriptLogPath: '/logs/task-0.log',
    summary: 'existing sum',
    error: 'existing err',
    startedAt: 1000,
    updatedAt: 5000,
    targetProfile: '',
    taskTitle: 'Base Goal',
    status: 'running',
    progressPercent: 50,
    currentActionText: 'reading',
  };
  const lowerPriorityIncoming = {
    ...baseTask,
    goal: '',
    lifecycleStatus: 'running',
    phaseHint: 'progress',
    source: 'subagent_list',
    toolCount: 1,
    lastTool: 'grep',
    toolNames: [''],
    filesRead: [''],
    filesWritten: undefined,
    transcriptLogPath: undefined,
    summary: undefined,
    resultSummary: undefined,
    error: undefined,
    updatedAt: 2000,
    targetProfile: '',
    status: 'running',
    progressPercent: 10,
    currentActionText: 'fallback text',
  };
  const merged = mergeSubagentRecord(baseTask, lowerPriorityIncoming);
  assert.equal(merged.source, 'live_event');
  assert.equal(merged.phaseHint, 'tool');
  assert.equal(merged.goal, 'Base Goal');
  assert.equal(merged.lastTool, 'read_file');
  assert.equal(merged.toolNames, undefined);
  assert.equal(merged.filesRead, undefined);
  assert.deepEqual(merged.filesWritten, ['w1.ts']);
  assert.equal(merged.transcriptLogPath, '/logs/task-0.log');
  assert.equal(merged.targetProfile, 'default');
  assert.equal(merged.error, 'existing err');

  // 两者 summary 均为空时 summary 字段不出现
  const noSummary = mergeSubagentRecord(
    { ...baseTask, summary: undefined, resultSummary: undefined, transcriptLogPath: undefined, targetProfile: 'keep-prof' },
    { ...lowerPriorityIncoming, summary: undefined, resultSummary: undefined, transcriptLogPath: undefined, targetProfile: '' },
  );
  assert.equal('summary' in noSummary, false);
  assert.equal(noSummary.targetProfile, 'keep-prof');

  // 2. reconcileSubagentRecords: aliasMap 重映射 existing & incoming + 空白 goal + 同 delegationId 不同 taskIndex 拒绝误并
  const aliasMap = new Map([
    ['deleg:old:0', 'real-1'],
    ['deleg:in:0', 'real-1'],
  ]);
  const res = reconcileSubagentRecords(
    [
      { ...baseTask, subagentId: 'deleg:old:0', goal: 'Aliased' },
      { ...baseTask, subagentId: 'real-same-deleg', delegationId: 'd-same', taskIndex: 0, goal: 'Same Deleg' },
    ],
    [
      { ...lowerPriorityIncoming, subagentId: 'deleg:in:0', goal: 'Aliased' },
      { ...lowerPriorityIncoming, subagentId: 'deleg:blank:0', goal: '   ' },
      { ...lowerPriorityIncoming, subagentId: 'deleg:d-same:1', delegationId: 'd-same', taskIndex: 1, goal: 'Same Deleg' },
    ],
    aliasMap,
  );
  assert.equal(res.merged.some((t) => t.subagentId === 'real-1'), true);
  assert.equal(res.merged.some((t) => t.subagentId === 'deleg:blank:0'), true);
  assert.equal(res.resolvedAliases.length, 0, '同 delegationId 不同 taskIndex 不得误并');
});

test('subagentDelegationScan: 补齐异步完成文本空内容、TASK 0/N、缺 status/api_calls/model/duration/timestamp 边界', () => {
  const msgs = [
    {
      id: 'm-tc-empty-id',
      role: 'assistant',
      timestamp: 1700000000,
      toolCalls: [
        {
          id: '',
          name: 'delegate_task',
          status: 'completed',
          rawArgs: { goal: 'No delegation id tool' },
          output: JSON.stringify({ status: 'running' }),
        },
        {
          id: 'tc-nomodel',
          name: 'delegate_task',
          status: 'completed',
          rawArgs: { goal: 'Plain async task' },
          output: JSON.stringify({ status: 'dispatched', delegation_id: 'dlg-plain' }),
        },
      ],
    },
    {
      id: 'm-user-empty',
      role: 'user',
      content: '',
    },
    {
      id: 'm-complete-edge',
      role: 'user',
      // 缺 timestamp (falsy) & TASK 0/2 触发 oneBased > 0 为 false 分支
      content: [
        '[ASYNC DELEGATION BATCH COMPLETE — dlg-plain]',
        '--- ✗ TASK 0/2: Plain async task  (1.5s) ---',
        '',
        '--- ✓ TASK 2/2: Orphan task with bad ts  (status=completed) ---',
        'Finished body',
        'Full live transcript: /opt/logs/task-1.log',
      ].join('\n'),
    },
    {
      id: 'm-bad-ts',
      role: 'system',
      timestamp: 'invalid-ts',
      content: [
        '[ASYNC DELEGATION BATCH COMPLETE — dlg-plain]',
        '--- ✗ TASK 1/1: Plain async task  (status=failed) ---',
        'Failure reason text',
      ].join('\n'),
    },
  ];

  const extracted = extractDelegationsFromMessages(msgs, 'sess-scan-edge');
  const plain = extracted.find((t) => t.delegationId === 'dlg-plain' && t.taskIndex === 0);
  assert.ok(plain);
  assert.equal(plain.lifecycleStatus, 'failed');
  assert.equal(plain.error, 'Failure reason text');
  assert.equal(plain.model, undefined);
  assert.equal(plain.durationSeconds, 1.5);
  const orphan = extracted.find((t) => t.delegationId === 'dlg-plain' && t.taskIndex === 1);
  assert.ok(orphan);
  assert.equal(orphan.durationSeconds, undefined);
  assert.equal(orphan.transcriptLogPath, '/opt/logs/task-1.log');
});
