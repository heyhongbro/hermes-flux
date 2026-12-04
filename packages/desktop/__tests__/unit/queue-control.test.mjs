import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPOSER_MAX_HEIGHT,
  COMPOSER_MIN_HEIGHT,
  applyEnqueueReceipt,
  buildLocalQueueEntry,
  buildQueuedDockHash,
  canSendDraft,
  clampComposerHeight,
  clearQueueForSession,
  clearRemoteQueueForGateway,
  insertSteerUserMessage,
  matchesQueueScope,
  planEnqueue,
  planEnterAction,
  planQueueAction,
  popNextLocalQueueEntry,
  queuedAfterAction,
  reconcileQueueFromResume,
  reconcileQueueOnTurnStarted,
  resolveComposerPhase,
  resolveQueueProtocol,
  selectQueuedMessagesForFocus,
  shouldShowQueueButton,
} from '../../dist/renderer/queueControl.mjs';

test('输入区高度：66 起、220 顶、回删可收回', async (t) => {
  await t.test('单行落在下界', () => {
    assert.equal(clampComposerHeight(22), COMPOSER_MIN_HEIGHT);
    assert.equal(clampComposerHeight(0), COMPOSER_MIN_HEIGHT);
  });

  await t.test('中间值原样返回', () => {
    assert.equal(clampComposerHeight(132), 132);
  });

  await t.test('超长封顶在 220，不再增长', () => {
    assert.equal(clampComposerHeight(682), COMPOSER_MAX_HEIGHT);
    assert.equal(clampComposerHeight(99999), COMPOSER_MAX_HEIGHT);
  });

  await t.test('非有限值回落到下界，绝不写 NaN 进 style', () => {
    assert.equal(clampComposerHeight(Number.NaN), COMPOSER_MIN_HEIGHT);
    assert.equal(clampComposerHeight(Number.POSITIVE_INFINITY), COMPOSER_MAX_HEIGHT);
  });

  await t.test('小数取整，避免半像素高度', () => {
    assert.equal(clampComposerHeight(87.6), 88);
  });
});

test('入队决策：空草稿跳过，两种失败给不同原因', async (t) => {
  await t.test('空草稿不是错误', () => {
    assert.deepEqual(planEnqueue({ text: '   ', hasGateway: true, hasLiveSession: true }), { kind: 'skip' });
  });

  await t.test('无网关与无实时通道必须是两条不同的提示', () => {
    const noGateway = planEnqueue({ text: 'hi', hasGateway: false, hasLiveSession: true });
    const noSession = planEnqueue({ text: 'hi', hasGateway: true, hasLiveSession: false });
    assert.deepEqual(noGateway, { kind: 'fail', reasonKey: 'chat.gatewayNotConnected' });
    assert.deepEqual(noSession, { kind: 'fail', reasonKey: 'dock.queueNoLive' });
    assert.notDeepEqual(noGateway, noSession, '两种失败不能共用一条文案');
  });

  await t.test('正常草稿带上 trim 后的文本', () => {
    assert.deepEqual(planEnqueue({ text: '  把队列行加进键盘导航  ', hasGateway: true, hasLiveSession: true }), {
      kind: 'submit',
      text: '把队列行加进键盘导航',
    });
  });
});

test('入队回执：判据是 status，且绝不把 streaming/started 塞进排队托盘', async (t) => {
  const scope = { sessionId: 'sess-1', gatewayId: 'gw-1' };

  await t.test('回执带准入 id 时落地为 canonical 可控队列行', () => {
    const outcome = applyEnqueueReceipt({ admission_id: 'adm-9', status: 'queued' }, '排队内容', scope);
    assert.equal(outcome.kind, 'queued');
    assert.deepEqual(outcome.kind === 'queued' ? outcome.entry : null, {
      id: 'adm-9',
      admissionId: 'adm-9',
      text: '排队内容',
      sessionId: 'sess-1',
      gatewayId: 'gw-1',
      source: 'canonical',
      controls: ['edit', 'steer', 'cancel'],
    });
  });

  await t.test('运行态排队无 admission_id 时落地为 remote-readonly，绝不伪造可调 RPC 的假 id', () => {
    const outcome = applyEnqueueReceipt({ status: 'queued', user_row_id: 44 }, '排队内容', scope);
    assert.equal(outcome.kind, 'queued');
    assert.equal(outcome.kind === 'queued' ? outcome.entry.source : '', 'remote-readonly');
    assert.deepEqual(outcome.kind === 'queued' ? outcome.entry.controls : null, []);
  });

  await t.test('空闲态提交：status=streaming/started 返回 started，不产生僵尸队列行', () => {
    assert.deepEqual(applyEnqueueReceipt({ status: 'streaming', user_row_id: 44507 }, '内容', scope), {
      kind: 'started',
    });
    assert.deepEqual(applyEnqueueReceipt({ status: 'started' }, '内容', scope), {
      kind: 'started',
    });
  });

  await t.test('无 status 或失败终态才判失败，并保留草稿', () => {
    assert.deepEqual(applyEnqueueReceipt({}, '内容', scope), { kind: 'failed', reasonKey: 'dock.queueFailed' });
    assert.deepEqual(applyEnqueueReceipt(null, '内容', scope), { kind: 'failed', reasonKey: 'dock.queueFailed' });
    assert.deepEqual(applyEnqueueReceipt(undefined, '内容', scope), { kind: 'failed', reasonKey: 'dock.queueFailed' });
    assert.deepEqual(applyEnqueueReceipt({ status: 'failed' }, '内容', scope), { kind: 'failed', reasonKey: 'dock.queueFailed' });
    assert.deepEqual(applyEnqueueReceipt({ status: 'terminal' }, '内容', scope), { kind: 'failed', reasonKey: 'dock.queueFailed' });
  });

  await t.test('status 大小写与空格不敏感', () => {
    assert.equal(applyEnqueueReceipt({ status: ' QUEUED ' }, 'x', scope).kind, 'queued');
  });

  await t.test('同一批多条排队行不会互相覆盖', () => {
    const a = applyEnqueueReceipt({ status: 'queued', user_row_id: 1 }, '第一条', scope);
    const b = applyEnqueueReceipt({ status: 'queued', user_row_id: 2 }, '第二条');
    const c = applyEnqueueReceipt({ status: 'queued' }, '第三条');
    assert.ok(a.kind === 'queued' && b.kind === 'queued' && c.kind === 'queued');
    assert.notEqual(a.entry.id, b.entry.id);
    assert.equal(c.entry.sessionId, '');
  });
});

test('输入舱相位与回车分派：渲染与按键必须读同一份真值', async (t) => {
  await t.test('相位只由本会话活跃回合决定', () => {
    assert.equal(resolveComposerPhase({ activeTurn: false }), 'idle');
    assert.equal(resolveComposerPhase({ activeTurn: true }), 'running');
  });

  await t.test('空闲态回车一律提交，含空草稿', () => {
    assert.deepEqual(planEnterAction({ phase: 'idle', text: '你好', attachmentCount: 0 }), { kind: 'submit' });
    assert.deepEqual(planEnterAction({ phase: 'idle', text: '', attachmentCount: 0 }), { kind: 'submit' });
  });

  await t.test('运行态回车入队，绝不返回阻断提示', () => {
    // 【规则】历史缺陷：运行态回车弹「当前回合仍在生成中」，用户无从下手；
    //   停止是主按钮职责，回车只负责把草稿交给队列。
    assert.deepEqual(planEnterAction({ phase: 'running', text: '排队内容', attachmentCount: 0 }), { kind: 'enqueue' });
  });

  await t.test('运行态空草稿静默跳过，不算失败', () => {
    assert.deepEqual(planEnterAction({ phase: 'running', text: '   ', attachmentCount: 0 }), { kind: 'ignore' });
  });

  await t.test('附件也算草稿', () => {
    assert.deepEqual(planEnterAction({ phase: 'running', text: '', attachmentCount: 1 }), { kind: 'enqueue' });
  });
});

test('队列三动作：按来源与控件权限分派，未知动作不落到取消', async (t) => {
  const canonicalEntry = { text: '文本', source: 'canonical', controls: ['edit', 'steer', 'cancel'] };
  const localEntry = { text: '本地文本', source: 'local', controls: ['edit', 'steer', 'cancel'] };
  const readonlyEntry = { text: '远端文本', source: 'remote-readonly', controls: [] };

  await t.test('Canonical 条目映射到对应 RPC', () => {
    assert.deepEqual(planQueueAction('queue-steer', canonicalEntry), {
      kind: 'canonical-steer',
      method: 'prompt.steer_queued',
    });
    assert.deepEqual(planQueueAction('queue-cancel', canonicalEntry), {
      kind: 'canonical-cancel',
      method: 'prompt.cancel',
    });
    assert.deepEqual(planQueueAction('queue-replace', { ...canonicalEntry, text: '待改的文本' }), {
      kind: 'canonical-replace',
      method: 'prompt.cancel',
      restoreText: '待改的文本',
    });
  });

  await t.test('Local 条目按流式状态区分打断重发与直接 send', () => {
    assert.deepEqual(planQueueAction('queue-cancel', localEntry), { kind: 'local-cancel' });
    assert.deepEqual(planQueueAction('queue-replace', localEntry), {
      kind: 'local-replace',
      restoreText: '本地文本',
    });
    assert.deepEqual(planQueueAction('queue-steer', localEntry, { isStreaming: true }), {
      kind: 'local-interrupt-and-send',
      text: '本地文本',
    });
    assert.deepEqual(planQueueAction('queue-steer', localEntry, {}), {
      kind: 'local-interrupt-and-send',
      text: '本地文本',
    });
    assert.deepEqual(planQueueAction('queue-steer', localEntry), {
      kind: 'local-interrupt-and-send',
      text: '本地文本',
    });
    assert.deepEqual(planQueueAction('queue-steer', localEntry, { isStreaming: false }), {
      kind: 'local-send',
      text: '本地文本',
    });
  });

  await t.test('remote-readonly 与未授权 controls 返回 unsupported', () => {
    assert.deepEqual(planQueueAction('queue-cancel', readonlyEntry), { kind: 'unsupported' });
    assert.deepEqual(planQueueAction('queue-steer', readonlyEntry), { kind: 'unsupported' });
    assert.deepEqual(
      planQueueAction('queue-steer', { text: 'x', source: 'canonical', controls: ['cancel'] }),
      { kind: 'unsupported' },
    );
  });

  await t.test('未知动作必须显式 unknown，绝不默认取消', () => {
    assert.deepEqual(planQueueAction('queue-up', canonicalEntry), { kind: 'unknown' });
    assert.deepEqual(planQueueAction('', localEntry), { kind: 'unknown' });
  });
});

test('动作成功后队列行必须移除（含立即发送）', async (t) => {
  const queued = [
    { admissionId: 'adm-1' },
    { admissionId: 'adm-2' },
    { admissionId: 'adm-3' },
  ];

  await t.test('只移除被操作的那一条', () => {
    assert.deepEqual(queuedAfterAction(queued, 'adm-2'), [
      { admissionId: 'adm-1' },
      { admissionId: 'adm-3' },
    ]);
  });

  await t.test('立即发送的行同样要移除，否则界面永久残留', () => {
    // 这条断言直接守护「steer 成功后不清理」这个缺陷：三个动作走同一条清理路径。
    assert.deepEqual(queuedAfterAction(queued, 'adm-1'), [
      { admissionId: 'adm-2' },
      { admissionId: 'adm-3' },
    ]);
  });

  await t.test('不存在的 id 不影响其它行', () => {
    assert.deepEqual(queuedAfterAction(queued, 'adm-404'), queued);
  });
});

test('主按钮可见性与可用性共用同一条草稿判据', async (t) => {
  await t.test('空文本无附件：发送禁用、入队隐藏', () => {
    assert.equal(canSendDraft({ text: '  ', attachmentCount: 0 }), false);
    assert.equal(shouldShowQueueButton({ text: '  ', attachmentCount: 0 }), false);
  });

  await t.test('有文本无附件：两者都成立', () => {
    assert.equal(canSendDraft({ text: 'hi', attachmentCount: 0 }), true);
    assert.equal(shouldShowQueueButton({ text: 'hi', attachmentCount: 0 }), true);
  });

  await t.test('只有附件也算有草稿', () => {
    assert.equal(canSendDraft({ text: '', attachmentCount: 2 }), true);
    assert.equal(shouldShowQueueButton({ text: '', attachmentCount: 2 }), true);
  });
});

test('双协议判定、会话隔离、FIFO 出队与对账清理', async (t) => {
  await t.test('resolveQueueProtocol 优先识别 canonical，其余回落 classic', () => {
    assert.equal(resolveQueueProtocol({ sessionProtocol: 'canonical', gatewaySessionAuthority: false }), 'canonical');
    assert.equal(resolveQueueProtocol({ sessionProtocol: 'classic', gatewaySessionAuthority: true }), 'canonical');
    assert.equal(resolveQueueProtocol({ sessionProtocol: 'classic', gatewaySessionAuthority: false }), 'classic');
    assert.equal(resolveQueueProtocol({}), 'classic');
  });

  await t.test('selectQueuedMessagesForFocus 严格隔离会话、群聊与网关', () => {
    const q1 = buildLocalQueueEntry({ sessionId: 's1', gatewayId: 'gw-a', text: 'A1', seq: 1, nowMs: 100 });
    const q2 = buildLocalQueueEntry({ sessionId: 's2', gatewayId: 'gw-a', text: 'B1', seq: 2, nowMs: 101 });
    const q3 = buildLocalQueueEntry({ sessionId: 's1', gatewayId: 'gw-b', text: 'A-B', seq: 3, nowMs: 102 });
    const q4 = buildLocalQueueEntry({ sessionId: 's3', text: 'no-gw', seq: 4 });
    assert.ok(q4.id.startsWith('local-q-'));

    assert.equal(matchesQueueScope(q1, { sessionId: 's1', gatewayId: 'gw-a' }), true);
    assert.equal(matchesQueueScope(q1, { sessionId: 's1', gatewayId: 'gw-b' }), false);
    assert.equal(matchesQueueScope(q1, { sessionId: '', gatewayId: 'gw-a' }), false);
    assert.equal(matchesQueueScope(q4, { sessionId: 's3', gatewayId: 'gw-a' }), true);

    assert.deepEqual(selectQueuedMessagesForFocus(undefined, { activeFocusType: 'session', activeSessionId: 's1' }), []);
    assert.deepEqual(
      selectQueuedMessagesForFocus([q1, q2, q3], { activeFocusType: 'session', activeSessionId: 's1', activeGatewayId: 'gw-a' }).map((q) => q.text),
      ['A1'],
    );
    assert.deepEqual(
      selectQueuedMessagesForFocus([q1, q2, q3], { activeFocusType: 'group', activeSessionId: 's1', activeGatewayId: 'gw-a' }),
      [],
    );
    assert.deepEqual(
      selectQueuedMessagesForFocus([q1], { activeFocusType: 'session', activeSessionId: '', activeGatewayId: 'gw-a' }),
      [],
    );
    assert.ok(buildQueuedDockHash([q1]).includes('local:edit,steer,cancel:0:A1'));
    assert.ok(buildQueuedDockHash([{ ...q1, steering: true }]).includes(':1:A1'));
  });

  await t.test('popNextLocalQueueEntry 按会话 FIFO 弹出且不影响其它会话与远端项', () => {
    const local1 = buildLocalQueueEntry({ sessionId: 's1', gatewayId: 'gw-a', text: 'first', seq: 1, nowMs: 1 });
    const local2 = buildLocalQueueEntry({ sessionId: 's1', gatewayId: 'gw-a', text: 'second', seq: 2, nowMs: 2 });
    const other = buildLocalQueueEntry({ sessionId: 's2', gatewayId: 'gw-a', text: 'other', seq: 3, nowMs: 3 });

    const { entry, remaining } = popNextLocalQueueEntry([other, local1, local2], { sessionId: 's1', gatewayId: 'gw-a' });
    assert.equal(entry?.text, 'first');
    assert.deepEqual(remaining.map((q) => q.text), ['other', 'second']);
    assert.equal(popNextLocalQueueEntry([other], { sessionId: 's1', gatewayId: 'gw-a' }).entry, null);
  });

  await t.test('reconcileQueueFromResume 同步 Canonical pending[] 与 Classic queued.user，同时保留本地队列', () => {
    const localS1 = buildLocalQueueEntry({ sessionId: 's1', gatewayId: 'gw-a', text: 'local', seq: 1, nowMs: 1 });
    const staleCanonicalS1 = {
      id: 'adm-old',
      admissionId: 'adm-old',
      text: 'old',
      sessionId: 's1',
      gatewayId: 'gw-a',
      source: 'canonical',
      controls: ['cancel'],
    };
    const otherSess = buildLocalQueueEntry({ sessionId: 's2', gatewayId: 'gw-a', text: 's2-local', seq: 2, nowMs: 2 });

    const canonicalSynced = reconcileQueueFromResume([localS1, staleCanonicalS1, otherSess], {
      sessionId: 's1',
      gatewayId: 'gw-a',
      protocol: 'canonical',
      resumeResult: {
        pending: [
          null,
          { admission_id: '', status: 'queued', text: 'skip' },
          { admission_id: 'adm-new', status: 'queued', text: 'server-1', controls: ['steer', 'replace'] },
          { admission_id: 'adm-edit-only', status: 'queued', text: 'server-edit', controls: ['replace'] },
          { admission_id: 'adm-empty-ctrl', status: 'queued', text: 'server-empty', controls: [] },
          { admission_id: 'adm-default', status: 'queued', text: 'server-def' },
          { admission_id: 'adm-steering', status: 'queued', text: 'server-2', steering: true, controls: ['steer', 'replace'] },
          { admission_id: 'adm-steering-def', status: 'queued', text: 'server-3', steering: true },
          { admission_id: 'adm-done', status: 'terminal', text: 'done' },
        ],
      },
    });
    assert.deepEqual(
      canonicalSynced.map((q) => ({ id: q.id, source: q.source, controls: q.controls })),
      [
        { id: localS1.id, source: 'local', controls: ['edit', 'steer', 'cancel'] },
        { id: otherSess.id, source: 'local', controls: ['edit', 'steer', 'cancel'] },
        { id: 'adm-new', source: 'canonical', controls: ['edit', 'steer', 'cancel'] },
        { id: 'adm-edit-only', source: 'canonical', controls: ['edit', 'cancel'] },
        { id: 'adm-empty-ctrl', source: 'canonical', controls: ['cancel'] },
        { id: 'adm-default', source: 'canonical', controls: ['edit', 'steer', 'cancel'] },
        { id: 'adm-steering', source: 'canonical', controls: ['cancel'] },
        { id: 'adm-steering-def', source: 'canonical', controls: ['cancel'] },
      ],
    );

    const classicSynced = reconcileQueueFromResume(canonicalSynced, {
      sessionId: 's1',
      gatewayId: 'gw-a',
      protocol: 'classic',
      resumeResult: { queued: { user: 'remote classic prompt' } },
    });
    assert.equal(classicSynced.some((q) => q.source === 'remote-readonly' && q.text === 'remote classic prompt'), true);
    assert.equal(classicSynced.some((q) => q.id === 'adm-new'), false);

    assert.equal(
      reconcileQueueFromResume([localS1], { sessionId: 's1', protocol: 'classic', resumeResult: null }).length,
      1,
    );
    assert.equal(
      reconcileQueueFromResume([localS1], { sessionId: 's1', protocol: 'classic', resumeResult: { queued: { user: '  ' } } }).length,
      1,
    );
    assert.equal(
      reconcileQueueFromResume([localS1], { sessionId: 's1', protocol: 'classic', resumeResult: { queued: 'invalid' } }).length,
      1,
    );
  });

  await t.test('reconcileQueueOnTurnStarted / clearRemoteQueueForGateway / clearQueueForSession 正确清理', () => {
    const localS1 = buildLocalQueueEntry({ sessionId: 's1', gatewayId: 'gw-a', text: 'local', seq: 1, nowMs: 1 });
    const remoteS1 = {
      id: 'remote-1',
      admissionId: 'remote-1',
      text: 'queued text',
      sessionId: 's1',
      gatewayId: 'gw-a',
      source: 'remote-readonly',
      controls: [],
    };
    const canonicalS1 = {
      id: 'adm-1',
      admissionId: 'adm-1',
      text: 'canonical text',
      sessionId: 's1',
      gatewayId: 'gw-a',
      source: 'canonical',
      controls: ['cancel'],
    };
    const canonicalGwB = {
      ...canonicalS1,
      id: 'adm-b',
      admissionId: 'adm-b',
      gatewayId: 'gw-b',
    };

    const afterStartText = reconcileQueueOnTurnStarted([localS1, canonicalS1], {
      sessionId: 's1',
      gatewayId: 'gw-a',
      startedText: 'canonical text',
    });
    assert.deepEqual(afterStartText.map((q) => q.id), [localS1.id]);

    const afterStartFallback = reconcileQueueOnTurnStarted([localS1, remoteS1], {
      sessionId: 's1',
      gatewayId: 'gw-a',
    });
    assert.deepEqual(afterStartFallback.map((q) => q.id), [localS1.id]);

    assert.equal(
      reconcileQueueOnTurnStarted([localS1], { sessionId: 's1', gatewayId: 'gw-a', startedText: 'none' }).length,
      1,
    );
    assert.equal(
      reconcileQueueOnTurnStarted([localS1, canonicalS1], { sessionId: 's1', gatewayId: 'gw-a', startedText: 'other' }).length,
      2,
    );
    assert.deepEqual(
      reconcileQueueOnTurnStarted([localS1, remoteS1], { sessionId: 's1', gatewayId: 'gw-a', startedText: '  ' }).map((q) => q.id),
      [localS1.id],
    );

    const afterDisconnect = clearRemoteQueueForGateway([localS1, remoteS1, canonicalS1, canonicalGwB], 'gw-a');
    assert.deepEqual(afterDisconnect.map((q) => q.id), [localS1.id, 'adm-b']);
    assert.deepEqual(clearRemoteQueueForGateway([localS1, remoteS1]).map((q) => q.id), [localS1.id]);

    const afterDelete = clearQueueForSession([localS1, remoteS1], { sessionId: 's1', gatewayId: 'gw-a' });
    assert.deepEqual(afterDelete, []);
    assert.deepEqual(clearQueueForSession(undefined, { sessionId: 's1' }), []);
    assert.deepEqual(clearQueueForSession([], { sessionId: 's1' }), []);
  });

  await t.test('insertSteerUserMessage 插在末尾流式 assistant 之前，无 assistant 时追加末尾', () => {
    const u1 = { role: 'user', content: 'q1' };
    const a1 = { role: 'assistant', content: 'partial' };
    const steer = { role: 'user', content: 'steer-1' };
    assert.deepEqual(insertSteerUserMessage([u1, a1], steer), [u1, steer, a1]);
    assert.deepEqual(insertSteerUserMessage([u1], steer), [u1, steer]);
    assert.deepEqual(insertSteerUserMessage([], steer), [steer]);
  });
});
