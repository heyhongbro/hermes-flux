import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SessionStatusStore,
  buildGroupScopeKey,
  buildSessionScopeKey,
  extractCompressionThreshold,
  normalizeSessionApprovalMode,
  reduceRightPodMode,
  resolveEffectiveCompressionRatio,
} from '../../dist/session/sessionStatusStore.js';

test('reduceRightPodMode - 四态互斥与全转移表', () => {
  // 1. toggle-status-bar
  assert.deepEqual(reduceRightPodMode({ kind: 'closed' }, { type: 'toggle-status-bar' }), { kind: 'status' });
  assert.deepEqual(
    reduceRightPodMode({ kind: 'files', returnTo: 'status' }, { type: 'toggle-status-bar' }),
    { kind: 'status' }
  );
  assert.deepEqual(reduceRightPodMode({ kind: 'status' }, { type: 'toggle-status-bar' }), { kind: 'closed' });
  assert.deepEqual(
    reduceRightPodMode({ kind: 'subagent', subagentId: 's1', returnTo: 'status' }, { type: 'toggle-status-bar' }),
    { kind: 'closed' }
  );

  // 2. toggle-files
  assert.deepEqual(reduceRightPodMode({ kind: 'closed' }, { type: 'toggle-files' }), {
    kind: 'files',
    returnTo: 'closed',
  });
  assert.deepEqual(reduceRightPodMode({ kind: 'status' }, { type: 'toggle-files' }), {
    kind: 'files',
    returnTo: 'closed',
  });
  assert.deepEqual(reduceRightPodMode({ kind: 'files', returnTo: 'status' }, { type: 'toggle-files' }), {
    kind: 'closed',
  });

  // 3. open-files & back-from-files
  const fromStatusFiles = reduceRightPodMode({ kind: 'status' }, { type: 'open-files' });
  assert.deepEqual(fromStatusFiles, { kind: 'files', returnTo: 'status' });
  assert.deepEqual(reduceRightPodMode(fromStatusFiles, { type: 'back-from-files' }), { kind: 'status' });
  assert.deepEqual(reduceRightPodMode({ kind: 'files', returnTo: 'closed' }, { type: 'back-from-files' }), {
    kind: 'closed',
  });

  // 4. open-subagent / back-from-subagent / resolve-subagent-id / close / session-switched
  const subFromStatus = reduceRightPodMode({ kind: 'status' }, { type: 'open-subagent', subagentId: 'deleg:d1:0' });
  assert.deepEqual(subFromStatus, { kind: 'subagent', subagentId: 'deleg:d1:0', returnTo: 'status' });
  const subFromClosed = reduceRightPodMode({ kind: 'closed' }, { type: 'open-subagent', subagentId: 'sub-2' });
  assert.deepEqual(subFromClosed, { kind: 'subagent', subagentId: 'sub-2', returnTo: 'closed' });
  assert.deepEqual(reduceRightPodMode(subFromStatus, { type: 'open-subagent', subagentId: 'sub-other' }), {
    kind: 'subagent',
    subagentId: 'sub-other',
    returnTo: 'status',
  });
  assert.deepEqual(
    reduceRightPodMode(subFromStatus, { type: 'resolve-subagent-id', oldId: 'deleg:d1:0', newId: 'sub-real' }),
    { kind: 'subagent', subagentId: 'sub-real', returnTo: 'status' }
  );
  assert.deepEqual(reduceRightPodMode(subFromStatus, { type: 'back-from-subagent' }), { kind: 'status' });
  assert.deepEqual(reduceRightPodMode(subFromClosed, { type: 'back-from-subagent' }), { kind: 'closed' });
  assert.deepEqual(
    reduceRightPodMode(subFromStatus, { type: 'session-switched', conversationMode: 'scratchpad' }),
    { kind: 'status' }
  );
  assert.deepEqual(
    reduceRightPodMode(subFromClosed, { type: 'session-switched', conversationMode: 'group_room' }),
    { kind: 'closed' }
  );
  assert.deepEqual(reduceRightPodMode(subFromStatus, { type: 'close' }), { kind: 'closed' });
});

test('extractCompressionThreshold & resolveEffectiveCompressionRatio - 严禁默认伪造', () => {
  // 真实网关结构（含 .config 包装）
  const parsed = extractCompressionThreshold({
    config: { compression: { enabled: true, threshold: 0.5, threshold_tokens: 500000 } },
  });
  assert.deepEqual(parsed, { ratio: 0.5, thresholdTokens: 500000 });
  assert.equal(resolveEffectiveCompressionRatio(parsed, 1000000), 0.5);
  assert.equal(resolveEffectiveCompressionRatio(parsed, 600000), 0.5);

  // 百分数 (1, 100] 换算
  const pct = extractCompressionThreshold({ compression: { threshold: 80 } });
  assert.deepEqual(pct, { ratio: 0.8, thresholdTokens: null });

  // 显式关闭或缺失返回 null（绝不编造 0.85 等默认值）
  assert.equal(extractCompressionThreshold({ compression: { enabled: false, threshold: 0.8 } }), null);
  assert.equal(extractCompressionThreshold({}), null);
  assert.equal(extractCompressionThreshold(null), null);
  assert.equal(extractCompressionThreshold({ compression: { threshold: 0 } }), null);
  assert.equal(extractCompressionThreshold({ compression: { threshold: 150 } }), null);
});

test('SessionStatusStore - sessionInfo, usage优先级, breakdown回填, Fail-Safe与群聊成员解析', () => {
  const store = new SessionStatusStore();
  const scopeKey = buildSessionScopeKey('sess-1');

  store.applySessionInfo(scopeKey, {
    cwd: '/repo/hermes-flux',
    branch: 'feat/status',
    model: 'claude-sonnet-4',
    provider: 'anthropic',
    usage: { input: 10, output: 5, compressions: 1, context_max: 200000, context_used: 40000, context_percent: 20 },
  });

  // SessionUsagePayload 严格优先消费 payload.usage
  store.applyUsagePayload(scopeKey, {
    usage: { input: 1200, output: 300, calls: 4, cache_hit_pct: 75, context_max: 1000000, context_used: 250000, context_percent: 25, compressions: 2 },
    input_tokens: 999999,
    config_context_length: 999999,
  });

  let scope = store.getScope(scopeKey);
  assert.equal(scope?.cwd, '/repo/hermes-flux');
  assert.equal(scope?.branch, 'feat/status');
  assert.equal(scope?.usage?.input, 1200, '必须优先读取契约 payload.usage，而非顶层兼容字段');
  assert.equal(scope?.usage?.contextMax, 1000000);
  assert.equal(scope?.usage?.cacheHitPct, 75);
  assert.equal(scope?.usage?.compressions, 2);

  // resume 刚建立时 usage 省略 context_*，必须保留已有/breakdown 窗口读数，不得归零闪退
  store.applyUsagePayload(scopeKey, { usage: { input: 1200, output: 300 } });
  scope = store.getScope(scopeKey);
  assert.equal(scope?.usage?.contextMax, 1000000);
  assert.equal(scope?.usage?.contextUsed, 250000);

  // Fail-Safe：报错不得清空上一次有效读数
  store.applyUsageError(scopeKey, 'temporary rpc glitch');
  scope = store.getScope(scopeKey);
  assert.equal(scope?.usageError, 'temporary rpc glitch');
  assert.equal(scope?.usage?.contextUsed, 250000);

  // 新会话未产生 usage 前，breakdown 回填 context_*
  const s2Key = buildSessionScopeKey('sess-2');
  store.setBreakdownLoading(s2Key);
  assert.equal(store.getScope(s2Key)?.breakdown.status, 'loading');
  store.applyContextBreakdown(s2Key, {
    categories: [{ id: 'system_prompt', label: 'System Prompt', tokens: 3000, color: 'var(--context-usage-1)' }],
    estimated_total: 3500,
    context_used: 3500,
    context_max: 200000,
    context_percent: 2,
    context_estimated: true,
    model: 'gpt-5',
    context_files: [{ path: 'AGENTS.md', tokens: 1200 }],
  });
  const s2 = store.getScope(s2Key);
  assert.equal(s2?.breakdown.status, 'ready');
  assert.equal(s2?.usage?.contextMax, 200000);
  assert.equal(s2?.usage?.contextUsed, 3500);

  // 群聊活跃：room.members 解析与秒级时间戳归一
  store.applyGroupState('room-9', {
    room: {
      room_id: 'room-9',
      name: '架构组',
      members: [{ member_id: 'mem-1', profile: 'arch', handle: 'arch_bot', display_name: '架构老王' }],
    },
    context: { routing: 'round_robin' },
    driver_status: {
      running: true,
      working: true,
      blocked: false,
      member_activity: [
        { member_id: 'mem-1', status: 'tool_calling', round_index: 2, tool: 'read_file', started_at: 1795280000.5 },
      ],
    },
  });
  const g = store.getScope(buildGroupScopeKey('room-9'))?.groupState;
  assert.equal(g?.name, '架构组');
  assert.equal(g?.routing, 'round_robin');
  assert.equal(g?.memberActivity[0]?.displayName, '架构老王');
  assert.equal(g?.memberActivity[0]?.startedAt, 1795280000500);

  store.deleteScope(scopeKey);
  assert.equal(store.getScope(scopeKey), undefined);

  // 压缩后 context_used 更新但省略 context_percent：必须按新用量重算百分比，不得残留旧 60%
  const s3Key = buildSessionScopeKey('sess-compress');
  store.applyUsagePayload(s3Key, {
    input_tokens: 6800,
    output_tokens: 2800,
    context_tokens: 9600,
    context_length: 16000,
  });
  let s3 = store.getScope(s3Key);
  assert.equal(s3?.usage?.input, 6800);
  assert.equal(s3?.usage?.output, 2800);
  assert.equal(s3?.usage?.contextPercent, 60);

  store.applyUsagePayload(s3Key, {
    input: 6800,
    output: 2800,
    context_used: 4800,
    context_max: 16000,
    compressions: 2,
  });
  s3 = store.getScope(s3Key);
  assert.equal(s3?.usage?.contextUsed, 4800);
  assert.equal(s3?.usage?.contextPercent, 30, 'session.compress 刷新用量时必须重算 contextPercent=30');

  // 哑读数 { context_used: 0, context_max: 0 } 不得冲掉已有 30%
  store.applyUsagePayload(s3Key, { context_used: 0, context_max: 0 });
  s3 = store.getScope(s3Key);
  assert.equal(s3?.usage?.contextPercent, 30);
});

test('normalizeSessionApprovalMode 与 applyGroupState pending_actions/counts 全分支覆盖', () => {
  assert.equal(normalizeSessionApprovalMode(null), undefined);
  assert.equal(normalizeSessionApprovalMode({ approval_mode: 'manual' }), 'manual');
  assert.equal(normalizeSessionApprovalMode({ approval_mode: 'smart' }), 'smart');
  assert.equal(normalizeSessionApprovalMode({ approval_mode: 'off' }), 'off');
  assert.equal(normalizeSessionApprovalMode({ yolo: true }), 'off');
  assert.equal(normalizeSessionApprovalMode({ edit_approval_policy: 'ask' }), 'manual');
  assert.equal(normalizeSessionApprovalMode({ approval_mode: 'unknown' }), undefined);

  const store = new SessionStatusStore();
  const sKey = buildSessionScopeKey('s-app');
  store.applySessionInfo(sKey, { approval_mode: 'manual' });
  assert.equal(store.getScope(sKey)?.approvalMode, 'manual');

  store.applyGroupState('room-act', {
    room: { room_id: 'room-act', name: 'ActRoom', members: [] },
    driver_status: {
      running: true,
      working: false,
      blocked: true,
      counts: { queued: 2, ignored: 'non-num' },
      member_activity: [],
      pending_actions: [
        null,
        [],
        { kind: 'approval', member_id: 'm1', task_id: '', request_id: 'r0' },
        {
          kind: 'approval',
          member_id: 'm1',
          task_id: 't1',
          request_id: 'r1',
          execution_generation: 3,
          command: 'ls',
          description: 'list',
          tool_name: 'terminal',
          choices: ['once', 'session', 'always', 'deny', 'invalid'],
          allow_session: true,
          allow_permanent: true,
        },
        {
          member_id: 'm2',
          task_id: 't2',
          request_id: 'r2',
          execution_generation: 'bad',
          allow_session: true,
          allow_permanent: true,
        },
        {
          member_id: 'm2b',
          task_id: 't2b',
          request_id: 'r2b',
          allow_session: false,
          allow_permanent: false,
        },
        { kind: 'prep', member_id: 'm3', task_id: 'prepare:install', error: 'missing dep' },
        { member_id: 'm3b', task_id: 'prepare:bare' },
        { kind: 'failed', member_id: 'm4', task_id: 't4', error: 'boom' },
        { member_id: 'm5', task_id: 't5', reason: 'timeout' },
        { member_id: 'm6', task_id: 't6', message: 'stalled' },
        { member_id: 'm7', task_id: 't7' },
        { member_id: 'm8', task_id: '' },
        { kind: 123, member_id: 99, task_id: null, request_id: 'r-non-str' },
      ],
    },
  });
  const snap = store.getScope(buildGroupScopeKey('room-act'))?.groupState;
  assert.deepEqual(snap?.counts, { queued: 2 });
  assert.equal(snap?.pendingActions.length, 9);
  assert.deepEqual(snap?.pendingActions[1].choices, ['once', 'session', 'always', 'deny']);
  assert.deepEqual(snap?.pendingActions[2].choices, ['once', 'deny']);
  assert.equal(snap?.pendingActions[3].kind, 'prepare');
  assert.equal(snap?.pendingActions[5].errorDetail, 'boom');
  assert.equal(snap?.pendingActions[6].errorDetail, 'timeout');
  assert.equal(snap?.pendingActions[7].errorDetail, 'stalled');
  assert.equal(snap?.pendingActions[8].errorDetail, undefined);
});

test('SessionStatusStore - buildSessionScopeKey/buildGroupScopeKey 与按网关隔离 compressionThreshold', () => {
  assert.equal(buildSessionScopeKey('s1'), 'session:s1');
  assert.equal(buildSessionScopeKey('s1', 'gw1'), 'gw:gw1:session:s1');
  assert.equal(buildGroupScopeKey('r1'), 'group:r1');
  assert.equal(buildGroupScopeKey('r1', 'gw2'), 'gw:gw2:group:r1');

  const store = new SessionStatusStore();
  store.setCompressionThreshold({ ratio: 0.6, thresholdTokens: 120000 }, 'gw1');
  store.setCompressionThreshold({ ratio: 0.9, thresholdTokens: null }, 'gw2');
  assert.deepEqual(store.getCompressionThreshold('gw1'), { ratio: 0.6, thresholdTokens: 120000 });
  assert.deepEqual(store.getCompressionThreshold('gw2'), { ratio: 0.9, thresholdTokens: null });
  assert.equal(store.getCompressionThreshold(), null);

  store.applyGroupState('r-shared', {
    room: { room_id: 'r-shared', name: 'GW2 Group', members: [] },
    driver_status: { running: false, working: false, blocked: false, member_activity: [] },
  }, 'gw2');
  assert.equal(store.getScope(buildGroupScopeKey('r-shared', 'gw2'))?.groupState?.name, 'GW2 Group');
  assert.equal(store.getScope(buildGroupScopeKey('r-shared', 'gw1')), undefined);
});

test('SessionStatusStore - isLazy 追踪、全零占位不锁死 ready、contextUsed 缺省回填与新回合失效刷新', () => {
  const store = new SessionStatusStore();
  const sKey = buildSessionScopeKey('sess-lazy-hist');

  // 1. session.info.lazy === true 记录为休眠态；全零 breakdown 占位必须保持 idle（绝不锁死为 ready）
  store.applySessionInfo(sKey, { cwd: '/repo/demo', model: 'deepseek-v4.1-flash', lazy: true });
  assert.equal(store.getScope(sKey)?.isLazy, true);

  store.setBreakdownLoading(sKey);
  store.applyContextBreakdown(sKey, {
    categories: [],
    context_used: 0,
    context_max: 0,
    context_percent: 0,
    estimated_total: 0,
    context_estimated: false,
    context_source: 'provider_usage',
    model: '',
  });
  assert.equal(store.getScope(sKey)?.breakdown.status, 'idle', '全零占位响应不得把 breakdown.status 锁死为 ready');
  assert.equal(store.getScope(sKey)?.isLazy, true);

  // 2b. 仅传 prevUsage.contextMax>0 & contextUsed:null 且 breakdown 省略 context_percent / non-array categories 时，必须按比例计算 contextPercent 并保留既有 max
  const sCalcKey = buildSessionScopeKey('sess-calc-pct');
  store.applyUsagePayload(sCalcKey, { context_max: 200000, calls: 0 });
  store.applyContextBreakdown(sCalcKey, {
    categories: undefined,
    context_files: undefined,
    estimated_total: 50000,
    context_max: 200000,
    context_percent: null,
    context_estimated: true,
    context_source: 'local_estimate',
    model: 'deepseek-v4.1-flash',
  });
  const calcScope = store.getScope(sCalcKey);
  assert.equal(calcScope?.usage?.contextUsed, 50000);
  assert.equal(calcScope?.usage?.contextMax, 200000);
  assert.equal(calcScope?.usage?.contextPercent, 25);

  // 2. 只有 context_max 而省略 context_used 的 usage 后，非零 breakdown 必须回填 contextUsed 并清除 isLazy
  store.applyUsagePayload(sKey, { context_max: 1000000, calls: 0 });
  assert.equal(store.getScope(sKey)?.usage?.contextUsed, null);

  store.applyContextBreakdown(sKey, {
    categories: [{ id: 'conversation', label: 'Conversation', tokens: 128000, color: 'var(--primary)' }],
    estimated_total: 145000,
    context_used: 145000,
    context_max: 1000000,
    context_percent: 15,
    context_estimated: true,
    context_source: 'local_estimate',
    model: 'deepseek-v4.1-flash',
    context_files: [{ path: 'AGENTS.md', label: 'AGENTS.md', chars: 400, est_tokens: 100, loaded: true, status: 'loaded' }],
  });
  let scope = store.getScope(sKey);
  assert.equal(scope?.isLazy, false);
  assert.equal(scope?.breakdown.status, 'ready');
  assert.equal(scope?.usage?.contextUsed, 145000);
  assert.equal(scope?.usage?.contextMax, 1000000);
  assert.equal(scope?.usage?.contextPercent, 15);

  // 3. 新回合 usage 到来且数值变化时，失效旧 breakdown 为 idle，保留既有 categories（INV-SUBAGENT-04）
  store.applyUsagePayload(sKey, {
    calls: 1,
    input: 2000,
    output: 500,
    context_used: 152000,
    context_max: 1000000,
  });
  scope = store.getScope(sKey);
  assert.equal(scope?.breakdown.status, 'idle');
  assert.equal(scope?.breakdown.categories.length, 1);
  assert.equal(scope?.usage?.contextUsed, 152000);
});

test('SessionStatusStore - applyContextBreakdown 回填缺失 contextMax 并保留既有 contextUsed/contextPercent', () => {
  const store = new SessionStatusStore();
  const s1 = buildSessionScopeKey('sess-fill-max');

  store.applyUsagePayload(s1, { context_used: 40000, context_max: 0, calls: 1 });
  store.applyContextBreakdown(s1, {
    categories: [{ id: 'conversation', label: 'Conversation', tokens: 40000 }],
    context_max: 200000,
    context_estimated: false,
  });
  const scope1 = store.getScope(s1);
  assert.equal(scope1?.usage?.contextUsed, 40000);
  assert.equal(scope1?.usage?.contextMax, 200000);
  assert.equal(scope1?.usage?.contextPercent, 20);

  const s2 = buildSessionScopeKey('sess-null-used');
  store.applyUsagePayload(s2, { context_max: 0, calls: 0 });
  store.applyContextBreakdown(s2, {
    categories: [{ id: 'system_prompt', label: 'System', tokens: 1000 }],
    context_max: 100000,
    context_estimated: false,
  });
  const scope2 = store.getScope(s2);
  assert.equal(scope2?.usage?.contextUsed, null);
  assert.equal(scope2?.usage?.contextMax, 100000);
  assert.equal(scope2?.usage?.contextPercent, null);
});

test('SessionStatusStore - isLazy 转换、breakdown ready 失效条件、zero-stub 边界与 prevUsage 保留策略', () => {
  const store = new SessionStatusStore();
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  // 1. applySessionInfo lazy transitions: true -> stays lazy on empty info -> cleared by lazy=false or usage object
  const skInfo = buildSessionScopeKey('sess-info-lazy');
  store.applySessionInfo(skInfo, { lazy: true });
  assert.equal(store.getScope(skInfo)?.isLazy, true);
  store.applySessionInfo(skInfo, { model: 'm1' });
  assert.equal(store.getScope(skInfo)?.isLazy, true);
  store.applySessionInfo(skInfo, { lazy: false });
  assert.equal(store.getScope(skInfo)?.isLazy, false);
  store.applySessionInfo(skInfo, { lazy: true });
  store.applySessionInfo(skInfo, { usage: { calls: 0 } });
  assert.equal(store.getScope(skInfo)?.isLazy, false);

  // 2. mergeUsageIntoScope clears isLazy individually via calls>0, contextUsed>0, contextMax>0
  const skCalls = buildSessionScopeKey('sess-u-calls');
  store.applySessionInfo(skCalls, { lazy: true });
  store.applyUsagePayload(skCalls, { calls: 0, context_used: 0, context_max: 0 });
  assert.equal(store.getScope(skCalls)?.isLazy, true);
  store.applyUsagePayload(skCalls, { calls: 1 });
  assert.equal(store.getScope(skCalls)?.isLazy, false);

  const skUsed = buildSessionScopeKey('sess-u-used');
  store.applySessionInfo(skUsed, { lazy: true });
  store.applyUsagePayload(skUsed, { calls: 0, context_used: 128 });
  assert.equal(store.getScope(skUsed)?.isLazy, false);

  const skMax = buildSessionScopeKey('sess-u-max');
  store.applySessionInfo(skMax, { lazy: true });
  store.applyUsagePayload(skMax, { calls: 0, context_max: 8192 });
  assert.equal(store.getScope(skMax)?.isLazy, false);

  // 3. breakdown invalidation: same calls & same contextUsed stays ready; changed calls or changed contextUsed invalidates; error stays error
  store.applyContextBreakdown(skUsed, {
    categories: [{ id: 'conversation', label: 'Conv', tokens: 128 }],
    context_max: 4096,
    context_used: 128,
    context_estimated: false,
  });
  store.applyUsagePayload(skUsed, { calls: 0, context_used: 128, context_max: 4096 });
  assert.equal(store.getScope(skUsed)?.breakdown.status, 'ready');

  store.applyUsagePayload(skUsed, { calls: 1, context_used: 128, context_max: 4096 });
  assert.equal(store.getScope(skUsed)?.breakdown.status, 'idle');

  store.applyContextBreakdown(skUsed, {
    categories: [{ id: 'conversation', label: 'Conv', tokens: 128 }],
    context_max: 4096,
    context_used: 128,
    context_estimated: false,
  });
  store.applyUsagePayload(skUsed, { calls: 1, context_used: 256, context_max: 4096 });
  assert.equal(store.getScope(skUsed)?.breakdown.status, 'idle');

  store.applyBreakdownError(skUsed, 'boom');
  store.applyUsagePayload(skUsed, { calls: 2, context_used: 512, context_max: 4096 });
  assert.equal(store.getScope(skUsed)?.breakdown.status, 'error');

  // 4. zero-stub vs non-zero-stub variants in applyContextBreakdown
  const skZero = buildSessionScopeKey('sess-zero-variants');
  store.applyBreakdownError(skZero, 'stale-err');
  const beforeStubNotify = notifications;
  store.applyContextBreakdown(skZero, { categories: [], context_files: [], context_max: 0, context_estimated: false });
  assert.equal(notifications, beforeStubNotify + 1);
  assert.equal(store.getScope(skZero)?.breakdown.status, 'idle');
  assert.equal(store.getScope(skZero)?.breakdown.error, undefined);

  store.applyContextBreakdown(skZero, { categories: [{ id: 'rules', label: 'Rules', tokens: 50 }], context_files: [], context_max: 0, context_estimated: false });
  assert.equal(store.getScope(skZero)?.breakdown.status, 'ready');

  const skFileOnly = buildSessionScopeKey('sess-file-only');
  store.applyContextBreakdown(skFileOnly, {
    categories: [],
    context_files: [{ path: 'README.md', label: 'README.md', chars: 10, est_tokens: 3, loaded: true, status: 'loaded' }],
    context_max: 0,
    context_estimated: false,
  });
  assert.equal(store.getScope(skFileOnly)?.breakdown.status, 'ready');

  // 5. prevUsage with valid contextMax>0 & non-null contextUsed (including 0) must NOT be overwritten
  const skKeep = buildSessionScopeKey('sess-keep-usage');
  store.applyUsagePayload(skKeep, { calls: 1, context_used: 0, context_max: 50000, context_percent: 0 });
  store.applyContextBreakdown(skKeep, {
    categories: [{ id: 'conversation', label: 'Conv', tokens: 100 }],
    context_used: 9999,
    context_max: 100000,
    context_percent: 10,
    context_estimated: false,
  });
  assert.equal(store.getScope(skKeep)?.usage?.contextUsed, 0);
  assert.equal(store.getScope(skKeep)?.usage?.contextMax, 50000);
  assert.equal(store.getScope(skKeep)?.usage?.contextPercent, 0);

  // 6. contextUsed=0 (omit context_max) and contextMax=0 (omit context_used) keep isLazy=true
  const skZeroUsedOnly = buildSessionScopeKey('sess-u-zero-used');
  store.applySessionInfo(skZeroUsedOnly, { lazy: true });
  store.applyUsagePayload(skZeroUsedOnly, { calls: 0, context_used: 0 });
  assert.equal(store.getScope(skZeroUsedOnly)?.isLazy, true);

  const skZeroMaxOnly = buildSessionScopeKey('sess-u-zero-max');
  store.applySessionInfo(skZeroMaxOnly, { lazy: true });
  store.applyUsagePayload(skZeroMaxOnly, { calls: 0, context_max: 0 });
  assert.equal(store.getScope(skZeroMaxOnly)?.isLazy, true);

  // 7. breakdown defensive slice() & [] fallback when categories/context_files omitted
  const skCopy = buildSessionScopeKey('sess-copy-guard');
  store.applyContextBreakdown(skCopy, {
    context_max: 1000,
    context_used: 100,
    context_estimated: false,
  });
  assert.equal(Array.isArray(store.getScope(skCopy)?.breakdown.categories), true);
  assert.equal(store.getScope(skCopy)?.breakdown.categories.length, 0);
  assert.equal(Array.isArray(store.getScope(skCopy)?.breakdown.contextFiles), true);
  assert.equal(store.getScope(skCopy)?.breakdown.contextFiles.length, 0);

  const mutCats = [{ id: 'sys', label: 'Sys', tokens: 50 }];
  const mutFiles = [{ path: 'a.md', label: 'a.md', chars: 5, est_tokens: 2, loaded: true, status: 'loaded' }];
  store.applyContextBreakdown(skCopy, {
    categories: mutCats,
    context_files: mutFiles,
    context_max: 1000,
    context_used: 50,
    context_estimated: false,
  });
  mutCats.push({ id: 'extra', label: 'Extra', tokens: 10 });
  mutFiles.push({ path: 'b.md', label: 'b.md', chars: 1, est_tokens: 1, loaded: true, status: 'loaded' });
  assert.equal(store.getScope(skCopy)?.breakdown.categories.length, 1);
  assert.equal(store.getScope(skCopy)?.breakdown.contextFiles.length, 1);

  // 8. prevUsage with valid contextMax>0 & contextUsed===null keeps prevUsage.contextMax instead of breakdown ctxMax
  const skPreserveMax = buildSessionScopeKey('sess-preserve-max');
  store.applyUsagePayload(skPreserveMax, { calls: 1, context_max: 200000 });
  store.applyContextBreakdown(skPreserveMax, {
    categories: [{ id: 'conversation', label: 'Conv', tokens: 50000 }],
    context_used: 50000,
    context_max: 100000,
    context_estimated: false,
  });
  assert.equal(store.getScope(skPreserveMax)?.usage?.contextMax, 200000);
  assert.equal(store.getScope(skPreserveMax)?.usage?.contextUsed, 50000);
  assert.equal(store.getScope(skPreserveMax)?.usage?.contextPercent, 25);

  unsub();
});
