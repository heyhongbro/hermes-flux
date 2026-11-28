import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLiveTranscriptLogRows,
  buildTerminalSummaryTranscriptRows,
  executeSubagentTranscriptLoad,
} from '../../dist/subagent/subagentTranscriptLog.js';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeBaseContext(overrides = {}) {
  const transcriptStates = overrides.transcriptStates ?? new Map();
  const transcriptUnsupported = overrides.transcriptUnsupported ?? new Set();
  let stale = false;
  let notifyCount = 0;
  const childIds = [];

  const ctx = {
    canonicalId: 'sub-1',
    scopedKey: 'default::sub-1',
    gwScope: 'default',
    task: {
      subagentId: 'sub-1',
      parentSessionId: 'sess-1',
      goal: 'Inspect',
      lifecycleStatus: 'running',
      phaseHint: 'tool',
      source: 'live_event',
      toolCount: 0,
      startedAt: 1000,
      updatedAt: 2000,
      targetProfile: 'default',
      taskTitle: 'Inspect',
      status: 'running',
      progressPercent: 10,
      currentActionText: '',
    },
    options: {
      subagentId: 'sub-1',
      storedSessionId: 'sess-1',
      bridge: { async request() { return { rows: [], available: true, running: false }; } },
      ...(overrides.options || {}),
    },
    transcriptStates,
    transcriptUnsupported,
    isStale: overrides.isStale ?? (() => stale),
    getTranscriptState: () =>
      transcriptStates.get(overrides.scopedKey ?? 'default::sub-1') ?? {
        status: 'idle',
        rows: [],
        nextCursor: null,
        running: false,
        available: false,
        transcriptUnsupported: false,
        updatedAt: 0,
      },
    loadTail: overrides.loadTail ?? (async () => {}),
    onChildSessionId: (cid) => childIds.push(cid),
    notify: () => { notifyCount += 1; },
    ...overrides,
  };
  return {
    ctx,
    setStale: (v) => { stale = v; },
    getNotifyCount: () => notifyCount,
    childIds,
  };
}

test('subagentTranscriptLog: parseLiveTranscriptLogRows 与 buildTerminalSummaryTranscriptRows 全边缘分支', () => {
  // 1. started 日期格式合法但无效 (2026-99-99) -> parseLogEntryEpochSeconds 返回 undefined；
  //    activeAssistant 已存在（无 reasoning）后接 think 再接 result -> 命中 else if (pendingThought) 且无旧 reasoning 分支；
  //    无 `->` 的 tool 行回退名 `'tool'`；非 final 截断由尾部扫描替换
  const rows = parseLiveTranscriptLogRows(
    [
      'started: 2026-99-99 10:00:00',
      '========================================',
      '10:00:01 user     | kickoff: Start check',
      '10:00:02 tool     | invalid_tool_format',
      '10:00:03 think    | mid-turn thought',
      '10:00:04 result   | tool ok 0.1s: ok body',
      '10:00:05 assistant| truncated body …(+42 chars)',
      '10:00:06 user     | follow up question',
    ].join('\n'),
    'Full un-truncated summary',
  );
  assert.equal(rows[0].role, 'user');
  assert.equal(rows[0].timestamp, undefined);
  assert.equal(rows[1].role, 'assistant');
  assert.equal(rows[1].reasoning, 'mid-turn thought');
  assert.equal(rows[1].tool_calls?.[0]?.name, 'tool');
  assert.equal(rows[2].role, 'assistant');
  assert.equal(rows[2].content, 'Full un-truncated summary');
  assert.equal(rows[3].role, 'user');
  assert.equal(rows[3].content, 'follow up question');

  // 2. buildTerminalSummaryTranscriptRows 无 startedAt/completedAt
  const summaryRows = buildTerminalSummaryTranscriptRows({
    subagentId: 's-sum',
    parentSessionId: 'p1',
    goal: 'Goal',
    lifecycleStatus: 'completed',
    phaseHint: 'idle',
    source: 'spawn_tree',
    toolCount: 0,
    summary: 'Done',
    startedAt: 0,
    updatedAt: 0,
    targetProfile: 'default',
    taskTitle: 'Goal',
    status: 'completed',
    progressPercent: 100,
    currentActionText: '',
  });
  assert.equal(summaryRows.length, 2);
  assert.equal('timestamp' in summaryRows[0], false);
  assert.equal('timestamp' in summaryRows[1], false);
});

test('executeSubagentTranscriptLoad: 覆盖分页恢复、reset、无 row_id、错型判定、过期丢弃与日志回退分支', async () => {
  // 1. 第一页成功 + 第二页非 -32601 抛错 -> 返回 partialState (isIncrementalError: true, nextCursor: 'c2')
  //    随后再次调用从 prevState.nextCursor='c2' 继续加载，遇 res.reset=true 清空旧行并忽略非数组 rows
  const { ctx: c1 } = makeBaseContext({
    options: {
      subagentId: 'sub-1',
      storedSessionId: 'sess-1',
      bridge: (() => {
        let call = 0;
        return {
          async request(_m, params) {
            call += 1;
            if (call === 1) {
              return {
                child_session_id: 'child-9',
                rows: [{ role: 'assistant', row_kind: 'message', tool_call_id: 'tc-x', content: null }],
                next_cursor: 'c2',
                running: true,
                available: true,
              };
            }
            if (call === 2) {
              assert.equal(params.cursor, 'c2');
              throw 'string-error';
            }
            if (call === 3) {
              assert.equal(params.cursor, 'c2');
              return { reset: true, rows: null, next_cursor: 'c3', running: true, available: true };
            }
            return {
              rows: [{ row_id: 7, role: 'assistant', row_kind: 'message', content: 'reset ok' }],
              next_cursor: null,
              running: false,
              available: true,
            };
          },
        };
      })(),
    },
  });
  const partial = await executeSubagentTranscriptLoad(c1);
  assert.equal(partial.status, 'ready');
  assert.equal(partial.isIncrementalError, true);
  assert.equal(partial.nextCursor, 'c2');
  assert.equal(partial.childSessionId, 'child-9');

  const afterReset = await executeSubagentTranscriptLoad(c1);
  assert.equal(afterReset.status, 'ready');
  assert.equal(afterReset.rows.length, 1);
  assert.equal(afterReset.rows[0].content, 'reset ok');

  // 2. 第一页直接抛 Error（无 knownChildId 且 accumulated 为空）-> status: 'error'
  const { ctx: cErr } = makeBaseContext({
    options: {
      subagentId: 'sub-err',
      storedSessionId: 'sess-1',
      bridge: { async request() { throw new Error('rpc boom'); } },
    },
  });
  const errState = await executeSubagentTranscriptLoad(cErr);
  assert.equal(errState.status, 'error');
  assert.equal(errState.error, 'rpc boom');
  assert.equal(errState.childSessionId, undefined);

  // 3. message 含 '-32601'（无 code 字段）识别为不支持；fetchTranscriptLogText 返回空白后退 degraded_tail（带 knownChildId）
  const { ctx: cMsg32601 } = makeBaseContext({
    task: {
      subagentId: 'sub-msg',
      parentSessionId: 'sess-1',
      childSessionId: 'child-known',
      transcriptLogPath: '/logs/t.log',
      goal: 'G',
      lifecycleStatus: 'queued',
      phaseHint: 'queued',
      source: 'live_event',
      toolCount: 0,
      startedAt: 100,
      updatedAt: 200,
      targetProfile: 'default',
      taskTitle: 'G',
      status: 'queued',
      progressPercent: 0,
      currentActionText: '',
    },
    options: {
      subagentId: 'sub-msg',
      storedSessionId: 'sess-1',
      bridge: { async request() { throw { message: 'unsupported -32601' }; } },
      fetchTranscriptLogText: async () => '   ',
    },
  });
  const degWithChild = await executeSubagentTranscriptLoad(cMsg32601);
  assert.equal(degWithChild.status, 'degraded_tail');
  assert.equal(degWithChild.running, true);
  assert.equal(degWithChild.childSessionId, 'child-known');

  // 4. fetchTranscriptLogText 解析成功（带 knownChildId & 不带 knownChildId）+ parsedLogRows 为空
  const { ctx: cLogChild } = makeBaseContext({
    task: {
      subagentId: 'sub-lc',
      parentSessionId: 'sess-1',
      childSessionId: 'child-lc',
      transcriptLogPath: '/logs/lc.log',
      goal: 'G',
      lifecycleStatus: 'running',
      phaseHint: 'tool',
      source: 'live_event',
      toolCount: 0,
      startedAt: 100,
      updatedAt: 200,
      targetProfile: 'default',
      taskTitle: 'G',
      status: 'running',
      progressPercent: 10,
      currentActionText: '',
    },
    options: {
      subagentId: 'sub-lc',
      storedSessionId: 'sess-1',
      bridge: { async request() { throw { code: -32601 }; } },
      fetchTranscriptLogText: async () => '00:00:01 user | kickoff: hello',
    },
  });
  const readyFromLog = await executeSubagentTranscriptLoad(cLogChild);
  assert.equal(readyFromLog.status, 'ready');
  assert.equal(readyFromLog.childSessionId, 'child-lc');

  const { ctx: cEmptyLog } = makeBaseContext({
    task: {
      subagentId: 'sub-el',
      parentSessionId: 'sess-1',
      transcriptLogPath: '/logs/el.log',
      goal: 'G',
      lifecycleStatus: 'running',
      phaseHint: 'tool',
      source: 'live_event',
      toolCount: 0,
      startedAt: 100,
      updatedAt: 200,
      targetProfile: 'default',
      taskTitle: 'G',
      status: 'running',
      progressPercent: 10,
      currentActionText: '',
    },
    options: {
      subagentId: 'sub-el',
      storedSessionId: 'sess-1',
      bridge: { async request() { throw { code: -32601 }; } },
      fetchTranscriptLogText: async () => '00:00:01 start | only start',
    },
  });
  const degEmptyLog = await executeSubagentTranscriptLoad(cEmptyLog);
  assert.equal(degEmptyLog.status, 'degraded_tail');

  // 5. 过期守卫：session.transcript 成功返回前 stale / catch 前 stale / fetchTranscriptLogText 前 stale / loadTail 前 stale
  const dReq = createDeferred();
  const stale1 = makeBaseContext({
    options: { subagentId: 's1', storedSessionId: 'sess-1', bridge: { request: () => dReq.promise } },
  });
  const pStale1 = executeSubagentTranscriptLoad(stale1.ctx);
  stale1.setStale(true);
  dReq.resolve({ rows: [{ row_id: 1, role: 'assistant', content: 'ignored' }] });
  assert.equal((await pStale1).status, 'loading');

  const dCatch = createDeferred();
  const stale2 = makeBaseContext({
    options: { subagentId: 's2', storedSessionId: 'sess-1', bridge: { request: () => dCatch.promise } },
  });
  const pStale2 = executeSubagentTranscriptLoad(stale2.ctx);
  stale2.setStale(true);
  dCatch.reject(new Error('late err'));
  assert.equal((await pStale2).status, 'loading');

  const dLog = createDeferred();
  const stale3 = makeBaseContext({
    task: {
      subagentId: 's3',
      parentSessionId: 'sess-1',
      transcriptLogPath: '/logs/s3.log',
      goal: 'G',
      lifecycleStatus: 'running',
      phaseHint: 'tool',
      source: 'live_event',
      toolCount: 0,
      startedAt: 100,
      updatedAt: 200,
      targetProfile: 'default',
      taskTitle: 'G',
      status: 'running',
      progressPercent: 10,
      currentActionText: '',
    },
    options: {
      subagentId: 's3',
      storedSessionId: 'sess-1',
      bridge: { async request() { throw { code: -32601 }; } },
      fetchTranscriptLogText: () => dLog.promise,
    },
  });
  const pStale3 = executeSubagentTranscriptLoad(stale3.ctx);
  stale3.setStale(true);
  dLog.resolve('00:00:01 user | hi');
  assert.equal((await pStale3).status, 'loading');

  const dTail = createDeferred();
  const stale4 = makeBaseContext({
    task: undefined,
    options: {
      subagentId: 's4',
      storedSessionId: 'sess-1',
      liveSessionId: 'live-1',
      bridge: { async request() { throw { code: -32601 }; } },
    },
    loadTail: () => dTail.promise,
  });
  const pStale4 = executeSubagentTranscriptLoad(stale4.ctx);
  stale4.setStale(true);
  dTail.resolve();
  assert.equal((await pStale4).status, 'loading');
});
