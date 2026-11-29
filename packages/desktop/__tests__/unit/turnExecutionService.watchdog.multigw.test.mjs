/**
 * TurnExecutionService 多网关看门狗隔离、权威探活与超时收口分支单测
 * (packages/desktop/__tests__/unit/turnExecutionService.watchdog.multigw.test.mjs)
 *
 * 拆分自 watchdog 主测试文件，专门覆盖：
 *   - settleWatchdogTimeout 空目标 / 跨网关 activeGw 解析（L297-368）
 *   - probeWatchdogAuthority 跨网关归属解析与 allowCross（L401-471）
 *   - handleWatchdogTimeout / disarm 的网关锁定（L473-568）
 *   - isStreamingActiveForCurrentSession 边界（L570-579）
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createTurnExecutionService } from '../../dist/renderer/services/turnExecutionService.mjs';
import { advanceTimers, createMockTurnDeps } from './helpers/turnExecutionHarness.mjs';

function makeRegistry(rows = []) {
  const map = new Map(
    rows.map((row) => [
      row.storedSessionId,
      {
        liveSessionId: row.liveSessionId || row.storedSessionId,
        messageId: row.messageId || 'ast-1',
        origin: 'local',
        startedAt: 1_700_000_000_000,
        lastActivityAt: row.lastActivityAt ?? 1_700_000_000_000,
        ...row,
      },
    ]),
  );
  return {
    map,
    hasSession: (sid) => map.has(sid),
    getBySession: (sid) => map.get(sid),
    listSessionIds: () => Array.from(map.keys()),
    removeSession: (sid) => {
      const entry = map.get(sid);
      map.delete(sid);
      return entry;
    },
    size: () => map.size,
  };
}

function enableTimers(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_700_000_000_000 });
}

test('watchdog 多网关: settleWatchdogTimeout 无目标会话时按 activeFocus/activeGateway 组合判定焦点', async (t) => {
  enableTimers(t);
  const cases = [];

  // (A) 单网关 + 超时后当前 activeGateway 漂移：仍必须收敛聚焦超时提示
  cases.push({
    name: 'single-gateway-drift',
    state: { isStreaming: true, activeSessionId: '', activeGatewayId: 'gw-old', activeFocus: { type: 'session' } },
    afterArm: (state) => { state.activeGatewayId = 'gw-new'; },
    expectFocused: true,
  });
  // (B) 多网关 + activeGateway 漂移：不再匹配锁定网关，不得误收敛
  cases.push({
    name: 'multi-gateway-drift',
    state: {
      isStreaming: true,
      gatewayCount: 2,
      activeSessionId: '',
      activeGatewayId: 'gw-old',
      activeFocus: { type: 'session' },
    },
    afterArm: (state) => { state.activeGatewayId = 'gw-new'; },
    expectFocused: false,
  });
  // (C) 多网关 + activeFocus 网关即锁定网关：命中焦点超时必须收敛
  cases.push({
    name: 'multi-gateway-focus-match',
    state: {
      isStreaming: true,
      gatewayCount: 2,
      activeSessionId: '',
      activeGatewayId: 'gw-a',
      activeFocus: { type: 'session', gatewayId: 'gw-b' },
    },
    expectFocused: true,
  });
  // (D) 多网关 + activeFocus 网关与 activeGateway 不一致（&& 语义会丢失焦点网关）
  cases.push({
    name: 'multi-gateway-and-mismatch',
    state: {
      isStreaming: true,
      gatewayCount: 2,
      activeSessionId: '',
      activeGatewayId: 'gw-a',
      activeFocus: { type: 'session', gatewayId: 'gw-b' },
    },
    expectFocused: true,
  });

  for (const item of cases) {
    let service;
    try {
      const { deps, state } = createMockTurnDeps({ state: item.state });
      deps.watchdogIdleTimeoutMs = 20;
      service = createTurnExecutionService(deps);
      service.armTurnWatchdog();
      item.afterArm?.(state);
      await advanceTimers(t, 20);
      assert.equal(state.isStreaming, !item.expectFocused, `${item.name}: isStreaming 收口状态错误`);
      assert.equal(
        state.dockNotice,
        item.expectFocused ? 'chat.watchdogTimeoutNotice' : '',
        `${item.name}: 超时提示判定错误`,
      );
    } finally {
      service?.disarmTurnWatchdog(true);
      t.mock.timers.reset();
      enableTimers(t);
    }
  }
});

test('watchdog 多网关: 无 streamRegistry 时 timedOutSessionId 分支按网关与焦点精确收敛', async (t) => {
  enableTimers(t);
  const cases = [];

  cases.push({
    name: 'single-gateway-drift',
    state: {
      isStreaming: true,
      gatewayCount: 1,
      activeSessionId: 'sess-active',
      activeGatewayId: 'gw-old',
      activeFocus: { type: 'session', sessionId: 'sess-active' },
      gatewayConnected: false,
    },
    afterArm: (state) => { state.activeGatewayId = 'gw-new'; },
    expectFocused: true,
  });
  cases.push({
    name: 'multi-gateway-drift',
    state: {
      isStreaming: true,
      gatewayCount: 2,
      activeSessionId: 'sess-active',
      activeGatewayId: 'gw-old',
      activeFocus: { type: 'session', sessionId: 'sess-active' },
      gatewayConnected: false,
    },
    afterArm: (state) => { state.activeGatewayId = 'gw-new'; },
    expectFocused: false,
  });
  cases.push({
    name: 'multi-gateway-focus-match',
    state: {
      isStreaming: true,
      gatewayCount: 2,
      activeSessionId: 'sess-active',
      activeGatewayId: 'gw-a',
      activeFocus: { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-a' },
      gatewayConnected: false,
    },
    expectFocused: true,
  });
  cases.push({
    name: 'multi-gateway-and-mismatch',
    state: {
      isStreaming: true,
      gatewayCount: 2,
      activeSessionId: 'sess-active',
      activeGatewayId: 'gw-b',
      activeFocus: { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-a' },
      gatewayConnected: false,
    },
    expectFocused: true,
  });
  cases.push({
    name: 'group-focus-never-settles-focus',
    state: {
      isStreaming: true,
      gatewayCount: 1,
      activeSessionId: '',
      activeFocus: { type: 'group', roomId: 'room-1' },
      gatewayConnected: false,
    },
    expectFocused: false,
  });

  for (const item of cases) {
    let service;
    try {
      const { deps, state } = createMockTurnDeps({
        state: item.state,
        activeStreamingContext: {
          activeStreamingMessageId: 'ast-bg',
          activeStreamingStoredSessionId: 'sess-bg',
          activeStreamingLiveId: 'live-bg',
        },
      });
      deps.watchdogIdleTimeoutMs = 20;
      service = createTurnExecutionService(deps);
      service.armTurnWatchdog();
      item.afterArm?.(state);
      // 离线态前两次 defer-offline，第三次超过 maxProbeFailures 后收敛
      await advanceTimers(t, 20);
      await advanceTimers(t, 20);
      await advanceTimers(t, 20);
      assert.equal(state.isStreaming, !item.expectFocused, `${item.name}: isStreaming 收口状态错误`);
      assert.equal(
        state.dockNotice,
        item.expectFocused ? 'chat.watchdogTimeoutNotice' : '',
        `${item.name}: 超时提示判定错误`,
      );
    } finally {
      service?.disarmTurnWatchdog(true);
      t.mock.timers.reset();
      enableTimers(t);
    }
  }
});

test('watchdog 多网关: 无网关锁定时 settle/probe 必须严格使用 undefined 作用域而不是 true/false', async (t) => {
  enableTimers(t);
  let service;
  try {
    const gwCalls = [];
    const resumeCalls = [];
    const reg = makeRegistry([{ storedSessionId: 'sess-active', messageId: 'ast-a' }]);
    const primaryClient = {
      call: async (method, params) => {
        resumeCalls.push({ method, params });
        return { running: false };
      },
    };
    const { deps, state } = createMockTurnDeps({
      state: {
        isStreaming: true,
        activeSessionId: 'sess-active',
        activeLiveSessionId: 'live-a',
        activeFocus: { type: 'session', sessionId: 'sess-active' },
        gatewayConnected: true,
      },
      gatewayClient: primaryClient,
    });
    deps.watchdogIdleTimeoutMs = 20;
    deps.getLiveStreamRegistryForGateway = (gw) => {
      gwCalls.push(gw);
      return gw === undefined ? reg : undefined;
    };
    deps.getClientForGateway = (gw) => (gw === undefined ? primaryClient : null);
    deps.isStreamNearBottom = () => false;
    service = createTurnExecutionService(deps);
    service.armTurnWatchdog();
    await advanceTimers(t, 20);

    assert.ok(resumeCalls.length > 0, '无网关锁定时仍必须对默认作用域发起权威探活');
    assert.equal(reg.hasSession('sess-active'), false, '确认结束的流必须从默认作用域注册表移除');
    assert.deepEqual(
      gwCalls.filter((gw) => gw !== undefined),
      [],
      '无网关锁定路径不得以 true/false 等伪作用域查询注册表',
    );
    assert.equal(state.isStreaming, false, '确认结束必须收敛流式状态');
  } finally {
    service?.disarmTurnWatchdog(true);
    t.mock.timers.reset();
  }
});

test('watchdog 多网关: activeGateway 漂移后必须锁定原网关探活，不得串到新网关', async (t) => {
  enableTimers(t);
  let service;
  try {
    const clientACalls = [];
    const clientBCalls = [];
    const regA = makeRegistry([{ storedSessionId: 'sess-a', messageId: 'ast-a' }]);
    const regB = makeRegistry([{ storedSessionId: 'sess-b', messageId: 'ast-b' }]);
    const clientA = {
      call: async (method, params) => {
        clientACalls.push({ method, params });
        return { running: true, inflight: { streaming: true } };
      },
    };
    const clientB = {
      call: async (method, params) => {
        clientBCalls.push({ method, params });
        return { running: true, inflight: { streaming: true } };
      },
    };
    const { deps, state } = createMockTurnDeps({
      state: {
        isStreaming: true,
        gatewayCount: 2,
        activeSessionId: 'sess-active',
        activeLiveSessionId: 'live-a',
        activeGatewayId: 'gw-a',
        activeFocus: { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-a' },
        gatewayConnected: true,
      },
    });
    deps.watchdogIdleTimeoutMs = 20;
    deps.getLiveStreamRegistryForGateway = (gw) => (gw === 'gw-a' ? regA : gw === 'gw-b' ? regB : undefined);
    deps.getClientForGateway = (gw) => (gw === 'gw-a' ? clientA : gw === 'gw-b' ? clientB : null);
    service = createTurnExecutionService(deps);
    service.armTurnWatchdog();

    // 用户已切到 gw-b，但看门狗必须继续按锁定网关 gw-a 探活
    state.activeFocus = { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-b' };
    state.activeGatewayId = 'gw-b';
    await advanceTimers(t, 20);

    assert.ok(clientACalls.length > 0, '锁定网关 gw-a 的流必须由 gw-a 客户端探活');
    assert.equal(clientACalls[0].params.session_id, 'sess-a', '必须锁定 gw-a 注册表中最久未活跃的流');
    assert.equal(clientBCalls.length, 0, '不得串到用户新切换的 gw-b 客户端探活');
    assert.equal(regA.hasSession('sess-a'), true, '仍在运行的 gw-a 流不得被误删');
  } finally {
    service?.disarmTurnWatchdog(true);
    t.mock.timers.reset();
  }
});

test('watchdog 多网关: disarm 必须按锁定网关判断剩余后台流，不随 activeFocus 漂移', async (t) => {
  enableTimers(t);
  let service;
  try {
    const gwCalls = [];
    const regA = makeRegistry([{ storedSessionId: 'sess-a' }]);
    const regB = makeRegistry();
    const { deps, state } = createMockTurnDeps({
      state: {
        isStreaming: true,
        gatewayCount: 2,
        activeSessionId: 'sess-active',
        activeGatewayId: 'gw-a',
        activeFocus: { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-a' },
      },
    });
    deps.getLiveStreamRegistryForGateway = (gw) => {
      gwCalls.push(gw);
      return gw === 'gw-a' ? regA : gw === 'gw-b' ? regB : undefined;
    };
    service = createTurnExecutionService(deps);
    service.armTurnWatchdog();

    state.activeFocus = { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-b' };
    state.activeGatewayId = 'gw-b';
    gwCalls.length = 0;
    service.disarmTurnWatchdog(false);

    assert.deepEqual(gwCalls, ['gw-a'], 'disarm 必须只查询锁定网关 gw-a 的活跃流');
  } finally {
    service?.disarmTurnWatchdog(true);
    t.mock.timers.reset();
  }
});

test('watchdog 多网关: 未锁定时 disarm 必须以真实网关解析注册表，且 activeFocus 缺失安全', (t) => {
  // (a) 未锁定时 activeFocus.gatewayId 优先；逻辑与/三元改写不得丢弃网关
  {
    const gwCalls = [];
    const regA = makeRegistry([{ storedSessionId: 'sess-a' }]);
    const { deps } = createMockTurnDeps({
      state: {
        gatewayCount: 2,
        activeSessionId: 'sess-active',
        activeGatewayId: undefined,
        activeFocus: { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-a' },
      },
    });
    deps.getLiveStreamRegistryForGateway = (gw) => {
      gwCalls.push(gw);
      return gw === 'gw-a' ? regA : undefined;
    };
    const service = createTurnExecutionService(deps);
    service.disarmTurnWatchdog(false);
    assert.deepEqual(gwCalls, ['gw-a'], '未锁定时必须使用 activeFocus 网关查询后台流');
  }

  // (b) activeFocus 完全缺失时可选链必须回退 activeGatewayId，不得抛错
  {
    const gwCalls = [];
    const regA = makeRegistry([{ storedSessionId: 'sess-a' }]);
    const { deps } = createMockTurnDeps({
      state: {
        gatewayCount: 2,
        activeSessionId: 'sess-active',
        activeGatewayId: 'gw-a',
        activeFocus: undefined,
      },
    });
    deps.getLiveStreamRegistryForGateway = (gw) => {
      gwCalls.push(gw);
      return gw === 'gw-a' ? regA : undefined;
    };
    const service = createTurnExecutionService(deps);
    assert.doesNotThrow(() => service.disarmTurnWatchdog(false), 'activeFocus 缺失时 disarm 必须安全');
    assert.deepEqual(gwCalls, ['gw-a'], 'activeFocus 缺失必须回退 activeGatewayId');
  }
});

test('watchdog 多网关: handleWatchdogTimeout 未锁定时的网关解析必须保留真实网关', async (t) => {
  enableTimers(t);
  const cases = [
    {
      name: 'focus-gateway-fallback',
      state: {
        isStreaming: true,
        gatewayCount: 2,
        activeSessionId: 'sess-active',
        activeGatewayId: undefined,
        activeFocus: { type: 'session', sessionId: 'sess-active' },
      },
      afterArm: (state) => { state.activeFocus = { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-a' }; },
    },
    {
      name: 'active-focus-missing',
      state: {
        isStreaming: true,
        gatewayCount: 2,
        activeSessionId: 'sess-active',
        activeGatewayId: undefined,
        activeFocus: undefined,
      },
      afterArm: () => {},
    },
  ];

  for (const item of cases) {
    let service;
    try {
      const resumeCalls = [];
      const regA = makeRegistry([{ storedSessionId: 'sess-a', messageId: 'ast-a' }]);
      const clientA = {
        call: async (method, params) => {
          resumeCalls.push({ method, params });
          return { running: true, inflight: { streaming: true } };
        },
      };
      const { deps, state } = createMockTurnDeps({ state: item.state });
      deps.watchdogIdleTimeoutMs = 20;
      deps.getLiveStreamRegistryForGateway = (gw) => (gw === undefined || gw === 'gw-a' ? regA : undefined);
      deps.getClientForGateway = (gw) => (gw === 'gw-a' && item.name === 'focus-gateway-fallback' ? clientA : null);
      service = createTurnExecutionService(deps);
      service.armTurnWatchdog();
      item.afterArm(state);
      await advanceTimers(t, 20);
      assert.equal(state.dockNotice, '', `${item.name}: 不得触发超时收口`);
      if (item.name === 'focus-gateway-fallback') {
        assert.equal(resumeCalls.length > 0, true, 'activeFocus 网关必须驱动权威探活');
      }
    } finally {
      service?.disarmTurnWatchdog(true);
      t.mock.timers.reset();
      enableTimers(t);
    }
  }
});

test('watchdog 多网关: allowCross 必须严格按 activeGw 与 gatewayCount 决策跨网关 profile', async (t) => {
  enableTimers(t);
  const cases = [
    { gatewayCount: 2, expectProfile: 'default' },
    { gatewayCount: 1, expectProfile: 'bot-cross' },
  ];

  for (const item of cases) {
    let service;
    try {
      const resumeCalls = [];
      const regA = makeRegistry([{ storedSessionId: 'sess-dup', messageId: 'ast-dup' }]);
      const clientA = {
        call: async (method, params) => {
          resumeCalls.push({ method, params });
          return { running: true, inflight: { streaming: true } };
        },
      };
      const { deps } = createMockTurnDeps({
        state: {
          isStreaming: true,
          gatewayCount: item.gatewayCount,
          activeSessionId: 'sess-active',
          activeGatewayId: 'gw-a',
          activeFocus: { type: 'session', sessionId: 'sess-active', gatewayId: 'gw-a' },
          profiles: [{ name: 'default' }],
          sessions: [{ id: 'sess-dup', gatewayId: 'gw-b', botName: 'bot-cross', title: 'Dup' }],
        },
      });
      deps.watchdogIdleTimeoutMs = 20;
      deps.getLiveStreamRegistryForGateway = (gw) => (gw === 'gw-a' ? regA : undefined);
      deps.getClientForGateway = (gw) => (gw === 'gw-a' ? clientA : null);
      service = createTurnExecutionService(deps);
      service.armTurnWatchdog();
      await advanceTimers(t, 20);

      assert.equal(resumeCalls.length, 1, `gatewayCount=${item.gatewayCount}: 必须发起一次权威探活`);
      assert.equal(resumeCalls[0].params.profile, item.expectProfile, `gatewayCount=${item.gatewayCount}: allowCross profile 决策错误`);
    } finally {
      service?.disarmTurnWatchdog(true);
      t.mock.timers.reset();
      enableTimers(t);
    }
  }
});

test('watchdog 多网关: session.resume 的 Extra inputs 兼容回退必须完整重试', async (t) => {
  enableTimers(t);
  let service;
  try {
    const calls = [];
    const client = {
      call: async (method, params) => {
        calls.push({ method, params });
        if (calls.length === 1) throw new Error('Extra inputs are not permitted');
        return { running: true, inflight: { streaming: true } };
      },
    };
    const { deps, state } = createMockTurnDeps({
      state: { isStreaming: true, activeSessionId: 'sess-1' },
      gatewayClient: client,
      activeStreamingContext: {
        activeStreamingMessageId: 'ast-1',
        activeStreamingStoredSessionId: 'sess-1',
        activeStreamingLiveId: 'live-1',
      },
    });
    deps.watchdogIdleTimeoutMs = 20;
    service = createTurnExecutionService(deps);
    service.armTurnWatchdog();
    await advanceTimers(t, 20);

    assert.equal(calls.length, 2, 'Extra inputs 报错必须去掉 omit_messages 完整重试一次');
    assert.equal(calls[0].params.omit_messages, true);
    assert.equal(calls[1].params.omit_messages, undefined);
    assert.equal(state.isStreaming, true, '重试成功后必须按仍在运行续期');
  } finally {
    service?.disarmTurnWatchdog(true);
    t.mock.timers.reset();
  }
});

test('watchdog 多网关: 超时收口必须使用流归属 Bot 名称清理运行态，且未注入贴底探测不得置底', async (t) => {
  enableTimers(t);
  let service;
  try {
    const pendingScrollCalls = [];
    const reg = makeRegistry([{ storedSessionId: 'sess-a', messageId: 'ast-a' }]);
    const { deps, state } = createMockTurnDeps({
      state: {
        isStreaming: true,
        gatewayCount: 1,
        activeSessionId: 'sess-a',
        activeLiveSessionId: 'live-a',
        activeFocus: { type: 'session', sessionId: 'sess-a' },
      },
      activeStreamingContext: {
        activeStreamingMessageId: 'ast-other',
        activeStreamingStoredSessionId: 'sess-other',
        activeStreamingLiveId: 'live-other',
        activeStreamingBotName: 'ctx-bot',
      },
    });
    deps.watchdogIdleTimeoutMs = 20;
    deps.getLiveStreamRegistry = () => reg;
    deps.resolveBotNameForSession = () => 'res-bot';
    deps.isStreamNearBottom = undefined;
    deps.setPendingScrollToBottom = (val) => pendingScrollCalls.push(val);
    deps.getActiveRunningBotNames().add('ctx-bot');
    deps.getActiveRunningBotNames().add('res-bot');
    service = createTurnExecutionService(deps);
    service.armTurnWatchdog();
    await advanceTimers(t, 20);

    assert.deepEqual(pendingScrollCalls, [], '未注入 isStreamNearBottom 时不得触发置底');
    assert.equal(deps.getActiveRunningBotNames().has('res-bot'), false, '必须清理流归属 Bot 的运行态');
    assert.equal(state.isStreaming, false);
    assert.equal(state.dockNotice, 'chat.watchdogTimeoutNotice');
  } finally {
    service?.disarmTurnWatchdog(true);
    t.mock.timers.reset();
  }
});

test('watchdog 多网关: isStreamingActiveForCurrentSession 必须严格识别空会话、缺失注册表与跨网关归属', () => {
  // (a) 空 activeSessionId 直接判非活跃
  {
    const { deps, state } = createMockTurnDeps({
      state: { isStreaming: true, activeSessionId: '' },
      activeStreamingContext: { activeStreamingStoredSessionId: '' },
    });
    const service = createTurnExecutionService(deps);
    assert.equal(service.isStreamingActiveForCurrentSession(), false, '空会话必须判非活跃');
    assert.equal(state.isStreaming, true);
  }

  // (b) 未注入 stream registry 时必须安全降级
  {
    const { deps } = createMockTurnDeps({
      state: { isStreaming: true, activeSessionId: 'sess-1' },
      activeStreamingContext: { activeStreamingStoredSessionId: 'sess-other' },
    });
    const service = createTurnExecutionService(deps);
    assert.equal(service.isStreamingActiveForCurrentSession(), false, '跨会话存储流不得判活跃');
  }

  // (c) 存储流 ID 不一致或非流式态必须判非活跃
  {
    const { deps } = createMockTurnDeps({
      state: { isStreaming: false, activeSessionId: 'sess-1' },
      activeStreamingContext: { activeStreamingStoredSessionId: 'sess-1' },
    });
    const service = createTurnExecutionService(deps);
    assert.equal(service.isStreamingActiveForCurrentSession(), false, '非流式态必须判非活跃');
  }

  // (d) 单网关时即使缺失归属记录也必须按 gatewayCount 下限判活跃（不得退化为归属比较）
  {
    const { deps } = createMockTurnDeps({
      state: {
        isStreaming: true,
        gatewayCount: 1,
        activeSessionId: 'sess-1',
        activeFocus: { type: 'session', sessionId: 'sess-1', gatewayId: 'gw-a' },
        activeGatewayId: 'gw-a',
      },
      activeStreamingContext: {
        activeStreamingStoredSessionId: 'sess-1',
        activeStreamingMessageId: 'ast-x',
      },
    });
    const service = createTurnExecutionService(deps);
    assert.equal(service.isStreamingActiveForCurrentSession(), true, '单网关必须按存储流直接判活跃');
  }

  // (e) 多网关缺失活跃消息 ID 仍判活跃；消息 ID 存在但无归属记录则判非活跃
  {
    const { deps } = createMockTurnDeps({
      state: {
        isStreaming: true,
        gatewayCount: 2,
        activeSessionId: 'sess-1',
        activeFocus: { type: 'session', sessionId: 'sess-1', gatewayId: 'gw-a' },
        activeGatewayId: 'gw-a',
      },
      activeStreamingContext: {
        activeStreamingStoredSessionId: 'sess-1',
        activeStreamingMessageId: null,
      },
    });
    const service = createTurnExecutionService(deps);
    assert.equal(service.isStreamingActiveForCurrentSession(), true, '缺失消息 ID 时多网关仍判活跃');
  }
  {
    const { deps } = createMockTurnDeps({
      state: {
        isStreaming: true,
        gatewayCount: 2,
        activeSessionId: 'sess-1',
        activeFocus: { type: 'session', sessionId: 'sess-1', gatewayId: 'gw-a' },
        activeGatewayId: 'gw-a',
      },
      activeStreamingContext: {
        activeStreamingStoredSessionId: 'sess-1',
        activeStreamingMessageId: 'ast-x',
      },
    });
    const service = createTurnExecutionService(deps);
    assert.equal(service.isStreamingActiveForCurrentSession(), false, '消息归属记录缺失时必须判非活跃');
  }
});
