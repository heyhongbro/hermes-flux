/**
 * HermesGatewayClient 移动端与跨端生命周期、心跳看门狗与候选地址单元测试
 *
 * 覆盖四大象限：
 * 1. 正向主路径 (Happy Path)：心跳正常触发 ping、候选池正确获取与轮换
 * 2. 极限与边界 (Boundary Limits)：禁用心跳/生命周期选项、disconnect 彻底清理定时器
 * 3. 负向与混沌 (Negative & Chaos)：心跳未响应触发超时看门狗主动斩断死连接、前台唤醒短路
 * 4. 竞态与时序 (Concurrency & Order)：visibilitychange 与 online 触发即刻唤醒重连与退避重置
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { HermesGatewayClient } from '../../dist/rpc/client.js';

test('HermesGatewayClient Lifecycle, Heartbeat & Failover Suite', async (t) => {
  await t.test('1. 正向主路径：连接成功后周期性启动心跳并发送 ping', async () => {
    // 1. Arrange: 准备 50ms 心跳周期的受控客户端
    const sentFrames = [];
    let closeCalled = false;
    const mockWs = {
      readyState: 1, // OPEN
      send(data) {
        const frame = JSON.parse(data);
        sentFrames.push(frame);
        if (frame.method === 'ping' && frame.id) {
          // 模拟网关秒级应答 pong，消除 RPC 挂起定时器
          setTimeout(() => {
            client['handleMessage'](
              JSON.stringify({
                jsonrpc: '2.0',
                id: frame.id,
                result: { pong: true },
              })
            );
          }, 0);
        }
      },
      close() {
        closeCalled = true;
      },
    };

    const client = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      enableHeartbeat: true,
      heartbeatIntervalMs: 40,
      heartbeatTimeoutMs: 150,
      enableLifecycleWake: false,
    });

    client['ws'] = mockWs;
    client['fsm'].transitionTo('CONNECTED');

    // 2. Act: 触发 startHeartbeat 并推进时钟
    client['startHeartbeat']();

    // 等待两次心跳周期
    await new Promise((r) => setTimeout(r, 95));

    // 3. Assert: 断言至少产生了一次心跳 ping 帧且未异常关闭连接
    const pingFrames = sentFrames.filter((f) => f.method === 'ping');
    assert.ok(pingFrames.length >= 1, `应至少发出 1 次心跳 ping 帧，实际: ${pingFrames.length}`);
    assert.equal(closeCalled, false, '正常心跳周期内不应主动关闭连接');

    // 清理
    client.disconnect();
  });

  await t.test('2. 负向混沌：心跳超时未收到应答，看门狗必须主动 close 斩断半开死连接', async () => {
    // 1. Arrange: 配置极短心跳与超时 (20ms 间隔，30ms 超时)
    let closeCalledTimes = 0;
    const mockWs = {
      readyState: 1,
      send() {
        // 故意不响应任何 ping，模拟网络单向半开
      },
      close() {
        closeCalledTimes++;
        this.readyState = 3;
      },
    };

    const client = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      enableHeartbeat: true,
      heartbeatIntervalMs: 20,
      heartbeatTimeoutMs: 30,
      enableLifecycleWake: false,
    });

    try {
      client['ws'] = mockWs;
      client['fsm'].transitionTo('CONNECTED');

      // 2. Act: 启动看门狗并等待心跳超时
      client['startHeartbeat']();
      await new Promise((r) => setTimeout(r, 120));

      // 3. Assert: 验证主动斩断连接
      assert.ok(closeCalledTimes >= 1, '心跳超时后看门狗必须主动调用 ws.close() 销毁死连接');
    } finally {
      client.disconnect();
    }
  });

  await t.test('3. 边界值：候选地址池正确识别、轮换与单一地址兜底', () => {
    // 1. Arrange: 包含 LAN 直连与 Relay 中继的双候选池
    const client = new HermesGatewayClient({
      url: 'ws://192.168.1.50:9119/api/ws',
      candidateUrls: ['ws://192.168.1.50:9119/api/ws', 'wss://relay.hermes.ai/session/42'],
      enableLifecycleWake: false,
    });

    // 2. Assert: 初始地址应为第一候选
    assert.equal(client.getActiveUrl(), 'ws://192.168.1.50:9119/api/ws');
    assert.equal(client.getCandidateUrls().length, 2);

    // 3. Act: 触发第一次轮换
    const second = client.rotateCandidate();
    assert.equal(second, 'wss://relay.hermes.ai/session/42', '应轮换到 Relay 中继候选');
    assert.equal(client.getActiveUrl(), 'wss://relay.hermes.ai/session/42');

    // 4. Act: 再次轮换应循环回 LAN 直连
    const looped = client.rotateCandidate();
    assert.equal(looped, 'ws://192.168.1.50:9119/api/ws', '应循环回首选地址');

    // 单一候选不发生改变
    const singleClient = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      enableLifecycleWake: false,
    });
    assert.equal(singleClient.rotateCandidate(), 'ws://127.0.0.1:9119/api/ws');

    client.disconnect();
    singleClient.disconnect();
  });

  await t.test('4. 时序与自愈：前台唤醒与 online 事件必须重置退避并立即重连', async () => {
    // 1. Arrange: 模拟全局 DOM 事件与退避状态
    let connectCalls = 0;
    const client = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      enableLifecycleWake: false, // 手动测试唤醒方法
    });

    // 劫持 connect 验证调用次数
    client.connect = () => {
      connectCalls++;
    };

    // 模拟经过多次失败后退避计数累积到 5
    client['fsm'].transitionTo('RECONNECTING');
    client['fsm']['attemptCount'] = 5;
    assert.equal(client['fsm']['attemptCount'], 5);

    // 2. Act: 模拟从后台回到前台或网络恢复，触发即刻唤醒
    client.wakeImmediately('visibilitychange:visible');

    // 3. Assert: 退避计数必须被清零，且必须即刻触发 connect()
    assert.equal(client['fsm']['attemptCount'], 0, '唤醒后退避累积计数必须被重置为 0');
    assert.equal(connectCalls, 1, '必须立即触发 1 次 connect 重连');

    // 4. Act: 若当前已经处于 CONNECTED 状态，唤醒应安全短路
    client['fsm'].transitionTo('CONNECTED');
    client.wakeImmediately('duplicate:test');
    assert.equal(connectCalls, 1, '已连接状态下唤醒不应重复触发 connect');

    client.disconnect();
  });

  await t.test('5. 资源回收：disconnect 彻底清理心跳定时器、重连定时器与监听器', () => {
    // 1. Arrange
    const client = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      enableHeartbeat: true,
      heartbeatIntervalMs: 1000,
      heartbeatTimeoutMs: 500,
      enableLifecycleWake: false,
    });

    client['fsm'].transitionTo('CONNECTED');
    client['startHeartbeat']();
    assert.ok(client['heartbeatTimer'], '心跳定时器应已启动');

    // 2. Act: 执行彻底断开
    client.disconnect();

    // 3. Assert: 所有计时器与引用全部归零
    assert.equal(client['heartbeatTimer'], null, '心跳定时器必须被清除置 null');
    assert.equal(client['heartbeatTimeoutHandle'], null, '心跳超时句柄必须被清除置 null');
    assert.equal(client['reconnectTimer'], null, '重连定时器必须被清除置 null');
    assert.equal(client.getState(), 'DISCONNECTED');
  });

  await t.test('6. 大附件上传护航：file.attach 等长耗时配置为 120s，且上传期间暂缓心跳 ping 防误杀，完成后恢复', async () => {
    assert.equal(HermesGatewayClient.LONG_RUNNING_METHOD_TIMEOUT_MS['file.attach'], 120_000);
    assert.equal(HermesGatewayClient.LONG_RUNNING_METHOD_TIMEOUT_MS['image.attach_bytes'], 120_000);
    assert.equal(HermesGatewayClient.LONG_RUNNING_METHOD_TIMEOUT_MS['pdf.attach'], 120_000);
    assert.equal(HermesGatewayClient.LONG_RUNNING_METHOD_TIMEOUT_MS['groups.attachment.upload'], 120_000);

    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const sentFrames = [];
    let closeCalls = 0;
    let client;
    const mockWs = {
      readyState: 1,
      send(data) {
        const frame = JSON.parse(data);
        sentFrames.push(frame);
        if (frame.method === 'ping' && frame.id) {
          client['handleMessage'](
            JSON.stringify({ jsonrpc: '2.0', id: frame.id, result: { pong: true } }),
          );
        }
      },
      close() {
        closeCalls += 1;
        this.readyState = 3;
      },
    };

    client = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      enableHeartbeat: true,
      heartbeatIntervalMs: 25,
      heartbeatTimeoutMs: 20,
      enableLifecycleWake: false,
    });

    try {
      client['ws'] = mockWs;
      client['fsm'].transitionTo('CONNECTED');
      client['startHeartbeat']();

      const attachPromise = client.call('file.attach', {
        session_id: 's-big',
        name: 'archive.zip',
        data_url: 'data:application/zip;base64,AAAA',
      });
      const attachId = sentFrames.find((f) => f.method === 'file.attach')?.id;
      assert.ok(attachId);

      // 推进多个心跳+超时窗口：大附件在途期间不得发 ping，更不得关闭连接
      t.mock.timers.tick(120);
      await Promise.resolve();
      assert.equal(
        sentFrames.filter((f) => f.method === 'ping').length,
        0,
        'bulk upload 在途期间不得触发心跳 ping',
      );
      assert.equal(closeCalls, 0);

      client['handleMessage'](
        JSON.stringify({
          jsonrpc: '2.0',
          id: attachId,
          result: {
            attached: true,
            name: 'archive.zip',
            path: '/tmp/archive.zip',
            ref_path: 'attachments/archive.zip',
            ref_text: '@file:attachments/archive.zip',
            uploaded: true,
          },
        }),
      );
      await attachPromise;

      // 上传结束后，下一个心跳周期必须恢复正常 ping（分步推进并在微任务中清理 pong 看门狗）
      t.mock.timers.tick(10);
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(
        sentFrames.filter((f) => f.method === 'ping').length >= 1,
        'bulk upload 完成后心跳必须自动恢复',
      );
      assert.equal(closeCalls, 0);

      // 非大附件 RPC 不得暂缓心跳且 activeBulkTransfers 保持 0
      const pingBeforeNonBulk = sentFrames.filter((f) => f.method === 'ping').length;
      const normalPromise = client.call('session.list', {});
      assert.equal(client['activeBulkTransfers'], 0, '非大附件 RPC 不得增加 activeBulkTransfers');
      const normalId = sentFrames.find((f) => f.method === 'session.list')?.id;
      t.mock.timers.tick(25);
      await Promise.resolve();
      await Promise.resolve();
      assert.ok(
        sentFrames.filter((f) => f.method === 'ping').length > pingBeforeNonBulk,
        '普通 RPC 在途期间不得暂缓心跳 ping',
      );
      client['handleMessage'](JSON.stringify({ jsonrpc: '2.0', id: normalId, result: { sessions: [] } }));
      await normalPromise;

      // 并发 2 个大附件：完成第 1 个后 activeBulkTransfers 仍为 1（不可归零）且继续暂缓心跳
      const bulk1 = client.call('file.attach', { session_id: 's-big', name: '1.bin' });
      const bulk2 = client.call('image.attach_bytes', { session_id: 's-big', filename: '2.png', content_base64: 'QQ==' });
      assert.equal(client['activeBulkTransfers'], 2);
      const id1 = sentFrames.find((f) => f.method === 'file.attach' && f.params?.name === '1.bin')?.id;
      const id2 = sentFrames.find((f) => f.method === 'image.attach_bytes')?.id;
      client['handleMessage'](JSON.stringify({ jsonrpc: '2.0', id: id1, result: { attached: true } }));
      await bulk1;
      assert.equal(client['activeBulkTransfers'], 1, '双并发完成其一后计数必须精准减为 1');
      const pingWhileOneBulk = sentFrames.filter((f) => f.method === 'ping').length;
      t.mock.timers.tick(60);
      await Promise.resolve();
      assert.equal(sentFrames.filter((f) => f.method === 'ping').length, pingWhileOneBulk, '仍有 1 个大附件在途时必须继续暂缓心跳');
      client['handleMessage'](JSON.stringify({ jsonrpc: '2.0', id: id2, result: { attached: true } }));
      await bulk2;
      assert.equal(client['activeBulkTransfers'], 0);

      // 超时 / RPC error / ws.send 抛错三类失败出口均须精准释放 activeBulkTransfers
      const timeoutCall = client.call('file.attach', { session_id: 's-big', name: 'to.bin' }, 15);
      assert.equal(client['activeBulkTransfers'], 1);
      t.mock.timers.tick(20);
      await assert.rejects(timeoutCall, /timed out/);
      assert.equal(client['activeBulkTransfers'], 0, '超时后必须释放 activeBulkTransfers');

      const errCall = client.call('file.attach', { session_id: 's-big', name: 'err.bin' });
      assert.equal(client['activeBulkTransfers'], 1);
      const errId = sentFrames.find((f) => f.method === 'file.attach' && f.params?.name === 'err.bin')?.id;
      client['handleMessage'](JSON.stringify({ jsonrpc: '2.0', id: errId, error: { code: -32000, message: 'reject' } }));
      await assert.rejects(errCall, { code: -32000, message: 'reject' });
      assert.equal(client['activeBulkTransfers'], 0, 'RPC 错误返回后必须释放 activeBulkTransfers');

      const origSend = mockWs.send;
      mockWs.send = () => { throw new Error('send boom'); };
      try {
        const sendFailCall = client.call('file.attach', { session_id: 's-big', name: 'send.bin' });
        await assert.rejects(sendFailCall, /send boom/);
        assert.equal(client['activeBulkTransfers'], 0, 'ws.send 同步抛错后必须释放 activeBulkTransfers');
      } finally {
        mockWs.send = origSend;
      }
    } finally {
      client.disconnect();
      t.mock.timers.reset();
    }
  });

  await t.test('6. onPingFailure 覆盖 heartbeat_timeout、heartbeat_error、probe_error、-32601 存活及主动断开静默', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    const failures = [];
    const latencies = [];
    let mode = 'timeout';
    const sentFrames = [];
    let client;
    const mockWs = {
      readyState: 1,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(raw) {
        const f = JSON.parse(raw);
        sentFrames.push(f);
        if (f.method === 'ping') {
          if (mode === 'throw') {
            throw new Error('send failure');
          }
          if (mode === 'rpc-err') {
            queueMicrotask(() => {
              client['handleMessage'](JSON.stringify({ jsonrpc: '2.0', id: f.id, error: { code: -32601, message: 'Method not found' } }));
            });
          }
        }
      },
      close() {
        this.readyState = 3;
      },
    };

    client = new HermesGatewayClient({
      url: 'ws://127.0.0.1:9119/api/ws',
      socketFactory: () => mockWs,
      enableHeartbeat: true,
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 40,
      probeTimeoutMs: 40,
      enableLifecycleWake: false,
      onPingLatency: (ms) => latencies.push(ms),
      onPingFailure: (reason) => failures.push(reason),
    });

    try {
      client['ws'] = mockWs;
      client['fsm'].transitionTo('CONNECTED');

      // 1. heartbeat_timeout（仅上报 1 次，且不重复报 heartbeat_error）
      client['startHeartbeat']();
      t.mock.timers.tick(100);
      await Promise.resolve();
      t.mock.timers.tick(45);
      await Promise.resolve();
      assert.deepEqual(failures, ['heartbeat_timeout']);

      // 2. heartbeat_error（ws.send 抛错立即触发，不重复触发 heartbeat_timeout）
      failures.length = 0;
      mode = 'throw';
      mockWs.readyState = 1;
      client['ws'] = mockWs;
      client['fsm'].transitionTo('CONNECTED');
      client['startHeartbeat']();
      t.mock.timers.tick(100);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      assert.deepEqual(failures, ['heartbeat_error']);
      client['stopHeartbeat']();

      // 3. numeric JSON-RPC error (-32601) 视为传输存活并记录延迟（不上报失败）
      failures.length = 0;
      latencies.length = 0;
      mode = 'rpc-err';
      client['startHeartbeat']();
      t.mock.timers.tick(100);
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
      assert.equal(failures.length, 0);
      assert.ok(latencies.length >= 1);
      client['stopHeartbeat']();

      // 4. probeOrWake 超时触发 probe_error，且发生在脱离 CONNECTED 状态之后
      failures.length = 0;
      mode = 'timeout';
      const probePromise = client.probeOrWake('manual');
      t.mock.timers.tick(45);
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      assert.equal(await probePromise, 'reconnecting');
      assert.deepEqual(failures, ['probe_error']);
      assert.notEqual(client.getState(), 'CONNECTED');

      // 5. disconnect() 主动断开后清理未决请求不得触发 onPingFailure
      failures.length = 0;
      mockWs.readyState = 1;
      client['ws'] = mockWs;
      client['fsm'].transitionTo('CONNECTED');
      client['startHeartbeat']();
      t.mock.timers.tick(100);
      client.disconnect();
      for (let i = 0; i < 6; i += 1) await Promise.resolve();
      assert.deepEqual(failures, []);
    } finally {
      client.disconnect();
      t.mock.timers.reset();
    }
  });
});
