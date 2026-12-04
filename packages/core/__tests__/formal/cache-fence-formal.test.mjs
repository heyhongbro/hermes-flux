import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  CacheService,
  MemoryCacheStore,
  buildChannelBounds,
  mergeRemoteWindow,
  messageKey,
  ROOM_CACHE_GATEWAY_ID,
} from '../../dist/index.js';

/**
 * 缓存子系统形式化不变量（定理 22~26）
 *
 * 目标不是复刻实现，而是在随机操作序列下断言"任何实现都必须满足"的性质。
 * 每条定理都对应一个真实会伤到用户的失效模式。
 */

const REF = { profile: 'default', channel: 'session', channelId: 'formal' };

function makeService(messageCap = 1000) {
  const store = new MemoryCacheStore();
  const service = new CacheService(store, { messageCap, sessionCap: 200, now: () => 1_700_000_000_000 });
  return { store, service };
}

const orderArb = fc.integer({ min: 1, max: 80 });

const rowArb = fc.record({
  orderKey: orderArb,
  displaySeq: fc.option(fc.integer({ min: 1, max: 200 }), { nil: undefined }),
  role: fc.constantFrom('user', 'assistant', 'system'),
  text: fc.string({ minLength: 0, maxLength: 12 }),
  timestamp: fc.integer({ min: 1_700_000_000_000, max: 1_700_000_100_000 }),
  status: fc.constantFrom('complete', 'interrupted'),
  withTools: fc.boolean(),
});

function toRow(spec, overrides = {}) {
  return {
    profile: REF.profile,
    channel: REF.channel,
    channelId: REF.channelId,
    orderKey: spec.orderKey,
    ...(typeof spec.displaySeq === 'number' ? { displaySeq: spec.displaySeq } : {}),
    role: spec.role,
    text: spec.text,
    timestamp: spec.timestamp,
    status: spec.status,
    toolCalls: spec.withTools
      ? [{ toolId: `t-${spec.orderKey}`, name: 'read_file', status: 'done' }]
      : undefined,
    ...overrides,
  };
}

function dedupe(rows) {
  const map = new Map();
  for (const row of rows) map.set(messageKey(row), row);
  return [...map.values()];
}

function maxOrder(rows) {
  return rows.reduce((max, row) => (row.orderKey > max ? row.orderKey : max), 0);
}

test('定理 22 [围栏不误删]: 调用前存在、且 orderKey > fenceMax 的行，在 applyRemoteWindow 后必须仍存在', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 1, maxLength: 10 }),
      fc.array(rowArb, { minLength: 0, maxLength: 10 }),
      async (localSpecs, remoteSpecs) => {
        const { service } = makeService();

        const local = dedupe(localSpecs.map((s) => toRow(s)));
        await service.appendRows(REF, local);

        const { fenceMax } = await service.openChannel(REF, 1000);

        // 模拟"拉取在途期间写入"：所有新行严格大于围栏基线
        const inFlightSpec = { ...localSpecs[0], orderKey: fenceMax + 1 + (localSpecs[0].orderKey % 5) };
        const inFlight = toRow(inFlightSpec);
        await service.appendRows(REF, [inFlight]);

        const remote = dedupe(remoteSpecs.map((s) => toRow(s)));
        const result = await service.applyRemoteWindow(REF, remote, fenceMax);

        const present = new Set(result.rows.map(messageKey));
        assert.ok(
          present.has(messageKey(inFlight)),
          `在途写入的行 ${inFlight.orderKey} 被围栏误删`
        );
      }
    ),
    { numRuns: 200 }
  );
});

test('定理 23 [上限不变量]: 任意操作序列后，单通道行数不超过 messageCap', async () => {
  const CAP = 20;

  const opArb = fc.oneof(
    fc.record({ kind: fc.constant('append'), rows: fc.array(rowArb, { minLength: 1, maxLength: 6 }) }),
    fc.record({
      kind: fc.constant('remote'),
      rows: fc.array(rowArb, { minLength: 0, maxLength: 6 }),
    }),
    fc.record({ kind: fc.constant('truncate'), target: orderArb })
  );

  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 12 }), async (ops) => {
      const { service } = makeService(CAP);

      for (const op of ops) {
        if (op.kind === 'append') {
          await service.appendRows(REF, dedupe(op.rows.map((s) => toRow(s))));
        } else if (op.kind === 'remote') {
          const { fenceMax } = await service.openChannel(REF, 1000);
          await service.applyRemoteWindow(REF, dedupe(op.rows.map((s) => toRow(s))), fenceMax);
        } else {
          await service.truncate(REF, op.target, null);
        }

        const { rows } = await service.openChannel(REF, 1000);
        assert.ok(rows.length <= CAP, `行数 ${rows.length} 超过上限 ${CAP}`);
      }
    }),
    { numRuns: 150 }
  );
});

test('定理 24 [截断有界]: 无 survivor 映射时，截断后所有行 orderKey ≤ target', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 0, maxLength: 12 }),
      orderArb,
      async (specs, target) => {
        const { service } = makeService();
        await service.appendRows(REF, dedupe(specs.map((s) => toRow(s))));

        const result = await service.truncate(REF, target, null);
        for (const row of result.rows) {
          assert.ok(row.orderKey <= target, `截断后仍残留 orderKey=${row.orderKey} > target=${target}`);
        }
      }
    ),
    { numRuns: 200 }
  );
});

test('定理 25 [窗口合并幂等]: 相同 (remote, fenceMax) 连续应用两次，第二次不再产生变化', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 0, maxLength: 8 }),
      fc.array(rowArb, { minLength: 0, maxLength: 8 }),
      async (localSpecs, remoteSpecs) => {
        const { service } = makeService();
        const local = dedupe(localSpecs.map((s) => toRow(s)));
        await service.appendRows(REF, local);

        const { fenceMax } = await service.openChannel(REF, 1000);
        const remote = dedupe(remoteSpecs.map((s) => toRow(s)));

        const first = await service.applyRemoteWindow(REF, remote, fenceMax);
        const second = await service.applyRemoteWindow(REF, remote, fenceMax);

        assert.deepEqual(
          second.rows.map((r) => [r.orderKey, r.displaySeq]).sort((a, b) => a[0] - b[0]),
          first.rows.map((r) => [r.orderKey, r.displaySeq]).sort((a, b) => a[0] - b[0]),
          '第二次合并改变了行集合或 displaySeq'
        );
        assert.deepEqual(second.evictedKeys, [], '第二次合并仍在剔除行，说明不幂等');
      }
    ),
    { numRuns: 200 }
  );
});

test('定理 27 [在途展示序不碰撞与强保序]: mergeRemoteWindow 中所有在途保留行 displaySeq 严格大于 remote 且互不重复', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 1, maxLength: 12 }),
      fc.array(rowArb, { minLength: 1, maxLength: 8 }),
      async (localSpecs, remoteSpecs) => {
        const local = dedupe(localSpecs.map((s) => toRow(s)));
        const remote = dedupe(remoteSpecs.map((s) => toRow(s))).map((r, idx) => ({ ...r, displaySeq: idx + 1 }));
        const remoteMax = maxOrder(remote);
        const remoteMaxSeq = remote.length;
        const remoteKeySet = new Set(remote.map(messageKey));

        // 构造全部视为在途或 pending 的场景（fenceMax < maxOrder(local)）
        const fenceMax = Math.max(0, remoteMax - 1);
        const first = mergeRemoteWindow({
          local,
          remote,
          fenceMax,
          remoteMax,
          pendingKeys: new Set(),
        });
        const second = mergeRemoteWindow({
          local: first.rows,
          remote,
          fenceMax,
          remoteMax,
          pendingKeys: new Set(),
        });

        const tailSeqs = [];
        for (const r of first.rows) {
          if (r.orderKey > remoteMax && !remoteKeySet.has(messageKey(r))) {
            assert.ok(
              typeof r.displaySeq === 'number' && r.displaySeq > remoteMaxSeq,
              `在途保留行 ${r.orderKey} 的 displaySeq=${r.displaySeq} 未严格大于 remoteMaxSeq=${remoteMaxSeq}`
            );
            tailSeqs.push(r.displaySeq);
          }
        }
        assert.equal(new Set(tailSeqs).size, tailSeqs.length, `在途保留行 displaySeq 发生碰撞: ${JSON.stringify(tailSeqs)}`);
        assert.deepEqual(second.rows, first.rows, 'mergeRemoteWindow 连续应用两次对 displaySeq 必须强幂等');
      }
    ),
    { numRuns: 1000 }
  );
});

test('定理 28 [appendRows 同键展示序不漂移]: 重复混入已有主键时保留原 displaySeq，仅新行严格递增', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 1, maxLength: 10 }),
      fc.array(rowArb, { minLength: 1, maxLength: 8 }),
      async (initialSpecs, appendSpecs) => {
        const { service } = makeService();
        const initial = dedupe(initialSpecs.map((s) => toRow(s))).map((r, i) => ({ ...r, displaySeq: i + 1 }));
        await service.applyRemoteWindow(REF, initial, 0);

        const initialSeqByKey = new Map(initial.map((r) => [messageKey(r), r.displaySeq]));
        const maxInitialSeq = initial.length;

        // 模拟 persistTurnToCache：混入部分既有行与新行（均不带 displaySeq）
        const incoming = dedupe(appendSpecs.map((s) => toRow(s, { displaySeq: undefined })));
        await service.appendRows(REF, incoming);

        const { rows } = await service.openChannel(REF, 1000);
        const newSeqs = [];
        for (const r of rows) {
          const key = messageKey(r);
          if (initialSeqByKey.has(key)) {
            assert.equal(r.displaySeq, initialSeqByKey.get(key), `已有行 ${key} 的 displaySeq 被篡改`);
          } else {
            assert.ok(
              typeof r.displaySeq === 'number' && r.displaySeq > maxInitialSeq,
              `新增行 ${key} 的 displaySeq=${r.displaySeq} 必须大于既有最大值 ${maxInitialSeq}`
            );
            newSeqs.push(r.displaySeq);
          }
        }
        assert.equal(new Set(newSeqs).size, newSeqs.length, '新增行 displaySeq 之间不得碰撞');
      }
    ),
    { numRuns: 1000 }
  );
});

test('定理 26 [pending 不可删]: pending 集合中的行，在窗口合并后必须仍存在', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 1, maxLength: 10 }),
      fc.array(rowArb, { minLength: 0, maxLength: 8 }),
      async (localSpecs, remoteSpecs) => {
        const { service } = makeService();
        const local = dedupe(localSpecs.map((s) => toRow(s)));
        await service.appendRows(REF, local);

        const { fenceMax } = await service.openChannel(REF, 1000);

        // 随机把一半本地行标为 pending
        const pending = new Set(local.filter((_, i) => i % 2 === 0).map(messageKey));

        const remote = dedupe(remoteSpecs.map((s) => toRow(s)));
        const result = await service.applyRemoteWindow(REF, remote, fenceMax, pending);

        const present = new Set(result.rows.map(messageKey));
        for (const key of pending) {
          assert.ok(present.has(key), `pending 行 ${key} 被删除`);
        }
      }
    ),
    { numRuns: 200 }
  );
});

test('定理 29 [readOlderRows 展示序精确切片]: 随机非单调 orderKey 下只取 displaySeq 严格更小的相邻前缀', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(fc.integer({ min: 1, max: 100000 }), { minLength: 2, maxLength: 30 }),
      fc.integer({ min: 1, max: 30 }),
      fc.integer({ min: 0, max: 29 }),
      async (orderKeys, limit, rawAnchorIdx) => {
        const { service } = makeService();
        const rows = orderKeys.map((k, idx) => ({
          profile: REF.profile,
          channel: REF.channel,
          channelId: REF.channelId,
          orderKey: k,
          displaySeq: idx + 1,
          role: 'assistant',
          text: `msg-${k}`,
          timestamp: 1_700_000_000_000 + idx,
          status: 'complete',
        }));
        await service.applyRemoteWindow(REF, rows, 0);

        const anchorIdx = rawAnchorIdx % orderKeys.length;
        const anchorKey = orderKeys[anchorIdx];
        const older = await service.readOlderRows(REF, anchorKey, limit);

        const expected = rows
          .slice(Math.max(0, anchorIdx - limit), anchorIdx)
          .reverse();
        assert.deepEqual(
          older.map((r) => r.orderKey),
          expected.map((r) => r.orderKey),
          '非单调 orderKey 通道下 readOlderRows 必须严格按 displaySeq 切片并返回倒序'
        );
        for (const r of older) {
          assert.ok(r.displaySeq < anchorIdx + 1, '绝不可返回展示序在锚点之后的行');
        }
      }
    ),
    { numRuns: 1000 }
  );
});

test('定理 30 [多网关 5 元组并行零串扰]: 相同 profile/channelId 下两网关随机交替读写删截，彼此零污染且游标前缀绝对不相交', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 1, maxLength: 8 }),
      fc.array(rowArb, { minLength: 1, maxLength: 8 }),
      fc.array(
        fc.oneof(
          fc.record({ kind: fc.constant('append'), rows: fc.array(rowArb, { minLength: 1, maxLength: 4 }) }),
          fc.record({ kind: fc.constant('remote'), rows: fc.array(rowArb, { minLength: 0, maxLength: 4 }) }),
          fc.record({ kind: fc.constant('truncate'), target: orderArb }),
          fc.record({ kind: fc.constant('drop') }),
        ),
        { minLength: 1, maxLength: 8 },
      ),
      async (initASpecs, initBSpecs, opsOnA) => {
        const refA = { gatewayId: 'gw-alpha', profile: 'default', channel: 'session', channelId: 'same-id' };
        const refB = { gatewayId: 'gw-beta', profile: 'default', channel: 'session', channelId: 'same-id' };
        const boundsA = buildChannelBounds(refA, 'full');
        const boundsB = buildChannelBounds(refB, 'full');
        assert.notDeepEqual(boundsA.lower, boundsB.lower);

        const { service } = makeService();
        const rowsA = dedupe(initASpecs.map((s) => toRow(s, { gatewayId: 'gw-alpha', channelId: 'same-id' })));
        const rowsB = dedupe(initBSpecs.map((s) => toRow(s, { gatewayId: 'gw-beta', channelId: 'same-id' })));
        await service.appendRows(refA, rowsA);
        await service.appendRows(refB, rowsB);

        const snapshotB = (await service.openChannel(refB, 1000)).rows;

        for (const op of opsOnA) {
          if (op.kind === 'append') {
            await service.appendRows(
              refA,
              dedupe(op.rows.map((s) => toRow(s, { gatewayId: 'gw-alpha', channelId: 'same-id' }))),
            );
          } else if (op.kind === 'remote') {
            const { fenceMax } = await service.openChannel(refA, 1000);
            await service.applyRemoteWindow(
              refA,
              dedupe(op.rows.map((s) => toRow(s, { gatewayId: 'gw-alpha', channelId: 'same-id' }))),
              fenceMax,
            );
          } else if (op.kind === 'truncate') {
            await service.truncate(refA, op.target, null);
          } else {
            await service.dropChannel(refA);
          }
        }

        const afterB = (await service.openChannel(refB, 1000)).rows;
        assert.deepEqual(afterB, snapshotB, '网关 A 的任何读写删截都绝不可改变网关 B 的通道快照');
      },
    ),
    { numRuns: 200 },
  );
});

test('定理 31 [多网关索引独立上限守恒]: 多网关混写与分桶读写严格各自保有 <= sessionCap 条，绝不互相挤死', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 1, max: 10 }),
      fc.array(fc.integer({ min: 1000, max: 5000 }), { minLength: 1, maxLength: 15 }),
      fc.array(fc.integer({ min: 1, max: 500 }), { minLength: 1, maxLength: 15 }),
      async (cap, tsA, tsB) => {
        const { service } = makeService();
        const capService = new CacheService(new MemoryCacheStore(), {
          sessionCap: cap,
          messageCap: 100,
          now: () => 1_700_000_000_000,
        });

        const rowsA = tsA.map((ts, i) => ({
          id: `a-${i}`,
          gatewayId: 'gw-a',
          profile: 'default',
          kind: 'session',
          title: `A-${i}`,
          timestamp: ts,
          isArchived: false,
          hidden: false,
          pinned: false,
          unread: false,
        }));
        const rowsB = tsB.map((ts, i) => ({
          id: `b-${i}`,
          gatewayId: 'gw-b',
          profile: 'default',
          kind: 'session',
          title: `B-${i}`,
          timestamp: ts,
          isArchived: false,
          hidden: false,
          pinned: false,
          unread: false,
        }));

        const keptMixed = await capService.writeSessions([...rowsA, ...rowsB]);
        const keptA = keptMixed.filter((r) => r.gatewayId === 'gw-a');
        const keptB = keptMixed.filter((r) => r.gatewayId === 'gw-b');
        assert.equal(keptA.length, Math.min(rowsA.length, cap));
        assert.equal(keptB.length, Math.min(rowsB.length, cap));

        // 独立分桶 writeSessions(rows, gw) 互不覆盖
        await service.writeSessions(rowsA.slice(0, cap), 'gw-a');
        await service.writeSessions(rowsB.slice(0, cap), 'gw-b');
        assert.equal((await service.readSessions('gw-a')).length, Math.min(rowsA.length, cap));
        assert.equal((await service.readSessions('gw-b')).length, Math.min(rowsB.length, cap));
      },
    ),
    { numRuns: 200 },
  );
});

test('定理 32 [群聊哨兵归属与 authorityEpoch 单调守恒]: 跨机同 room 恒落 __room__ 且低 epoch 写入绝不覆盖高 epoch 快照', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.stringMatching(/^[a-z0-9]{1,8}$/),
      fc.array(rowArb, { minLength: 1, maxLength: 8 }),
      fc.array(rowArb, { minLength: 0, maxLength: 6 }),
      fc.integer({ min: 2, max: 50 }),
      fc.integer({ min: 1, max: 49 }),
      async (roomSuffix, highSpecs, staleSpecs, highEpoch, rawDelta) => {
        const lowEpoch = Math.max(0, highEpoch - 1 - (rawDelta % highEpoch));
        const roomId = `room-${roomSuffix}`;
        const refHigh = {
          gatewayId: 'gw-primary',
          profile: '',
          channel: 'room',
          channelId: roomId,
          authorityEpoch: highEpoch,
        };
        const refReadOther = {
          gatewayId: 'gw-promoted',
          profile: '',
          channel: 'room',
          channelId: roomId,
        };
        const refStale = {
          gatewayId: 'gw-old-primary',
          profile: '',
          channel: 'room',
          channelId: roomId,
          authorityEpoch: lowEpoch,
        };

        assert.equal(buildChannelBounds(refHigh, 'full').lower[0], ROOM_CACHE_GATEWAY_ID);
        assert.equal(buildChannelBounds(refReadOther, 'full').lower[0], ROOM_CACHE_GATEWAY_ID);

        const { service } = makeService();
        const highRows = dedupe(
          highSpecs.map((s) =>
            toRow(s, { gatewayId: ROOM_CACHE_GATEWAY_ID, profile: '', channel: 'room', channelId: roomId }),
          ),
        );
        await service.appendRows(refHigh, highRows);
        const beforeStale = await service.openChannel(refReadOther, 1000);
        assert.equal(beforeStale.rows.length, highRows.length);

        const staleRows = dedupe(
          staleSpecs.map((s) =>
            toRow(s, { gatewayId: ROOM_CACHE_GATEWAY_ID, profile: '', channel: 'room', channelId: roomId }),
          ),
        );
        await service.applyRemoteWindow(refStale, staleRows, beforeStale.fenceMax);
        const afterStale = await service.openChannel(refReadOther, 1000);
        assert.deepEqual(
          afterStale.rows.map((r) => [r.orderKey, r.text]),
          beforeStale.rows.map((r) => [r.orderKey, r.text]),
          '低 authorityEpoch 的陈旧节点绝不可覆盖或清空高代际群聊缓存',
        );
      },
    ),
    { numRuns: 200 },
  );
});

test('定理 32 [INV-CACHE-12 replaceWindow 零碰撞与在途守恒]: replaceWindow=true 淘汰围栏内陈旧行、保留在途/pending、无重复 displaySeq 且强幂等', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(rowArb, { minLength: 1, maxLength: 15 }),
      fc.array(rowArb, { minLength: 1, maxLength: 10 }),
      fc.integer({ min: 1, max: 80 }),
      fc.array(fc.integer({ min: 1, max: 80 }), { minLength: 0, maxLength: 3 }),
      async (localSpecs, remoteSpecs, rawFenceMax, pendingOrders) => {
        const local = dedupe(localSpecs.map((s) => toRow(s)));
        const remote = dedupe(remoteSpecs.map((s) => toRow(s))).map((r, idx) => ({ ...r, displaySeq: idx + 1 }));
        const remoteMax = maxOrder(remote);
        const remoteKeySet = new Set(remote.map(messageKey));
        const pendingKeys = new Set(
          local.filter((r) => pendingOrders.includes(r.orderKey)).map(messageKey),
        );
        const fenceMax = rawFenceMax;

        const first = mergeRemoteWindow({
          local,
          remote,
          fenceMax,
          remoteMax,
          pendingKeys,
          replaceWindow: true,
        });
        const second = mergeRemoteWindow({
          local: first.rows,
          remote,
          fenceMax,
          remoteMax,
          pendingKeys,
          replaceWindow: true,
        });

        // 1. 围栏保护：所有 orderKey > fenceMax 的本地行绝不被误删
        const present = new Set(first.rows.map(messageKey));
        for (const r of local) {
          if (r.orderKey > fenceMax) {
            assert.ok(present.has(messageKey(r)), `replaceWindow 误删了在途行 ${r.orderKey} > fenceMax=${fenceMax}`);
          }
          // 2. 围栏内非 remote 且非 pending 的陈旧行必须被剔除
          if (r.orderKey <= fenceMax && !remoteKeySet.has(messageKey(r)) && !pendingKeys.has(messageKey(r))) {
            assert.ok(!present.has(messageKey(r)), `replaceWindow 未剔除围栏内陈旧行 ${r.orderKey}`);
          }
        }

        // 3. displaySeq 绝不重复碰撞
        const seqs = first.rows.map((r) => r.displaySeq);
        assert.equal(new Set(seqs).size, seqs.length, `replaceWindow 后出现重复 displaySeq: ${JSON.stringify(seqs)}`);

        // 4. 连续应用两次强幂等
        assert.deepEqual(second.rows, first.rows, 'mergeRemoteWindow(replaceWindow=true) 必须强幂等');
        assert.deepEqual(second.evictedKeys, [], '第二次 replaceWindow 不得继续淘汰行');
      },
    ),
    { numRuns: 500 },
  );
});
