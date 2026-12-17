/**
 * 媒体解析器多网关 / 缓存 / 成果物协调补充契约 (Media Resolver Multi-Gateway Contract)
 * (packages/desktop/__tests__/unit/mediaResolver.multi-gateway.test.mjs)
 *
 * 【设计意图 (Why)】
 *   主测试文件已接近 1500 行体积上限，这里补齐 Gate 5 变异缺口：
 *     1. isRelativeMediaPath 判定矩阵与 cwd 拼接边界（绝对路径绝不越界回退）；
 *     2. 显式 scope 的网关 / URL / profile / session 优先级与缓存键隔离；
 *     3. 非音频相对路径的两段式回退与安全结果判定；
 *     4. 多网关消息过滤、成果物 gatewayId 透传与作用域缓存失效；
 *     5. 目录核验去重 / 幂等通知与缓存签名对可变字段的敏感性。
 * 【约束与规则 (Rules)】
 *   - 用例只驱动公开工厂（createMediaResolver / knownFiles / deliverableCoordinator）；
 *   - 异步核验通过微任务冲刷等待，严禁真实定时器休眠。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { joinWorkspacePath } from '@hermes-flux/core';

import {
  createMediaResolver,
  createSessionDeliverableCoordinator,
  createSessionKnownFilesResolver,
} from '../../dist/renderer/services/mediaResolver.mjs';

const DATA_PREFIX = 'data:image/png;base64,';

/** 仅冲刷微任务队列：目录核验链路全部是 Promise 微任务，无需真实定时器。 */
async function flushMicrotasks(rounds = 40) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

function baseState(overrides = {}) {
  return {
    gatewayUrl: '',
    profileName: 'default',
    activeSessionId: 'sess-mg',
    isStreaming: false,
    sessions: [],
    messages: [],
    artifacts: [],
    ...overrides,
  };
}

test('createMediaResolver: 相对/绝对路径判定矩阵严格约束 cwd 拼接边界', async () => {
  const cwd = '/ws/proj';
  const attempts = [];
  const normalizeAbsolute = (raw) => joinWorkspacePath(cwd, raw);
  const state = baseState({
    activeSessionId: 'sess-rel-matrix',
    sessionCwds: { 'sess-rel-matrix': cwd },
  });
  const resolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        attempts.push(p);
        if (p === normalizeAbsolute('output/chart.png')) return `${DATA_PREFIX}REL1`;
        if (p === normalizeAbsolute('sub/')) return `${DATA_PREFIX}REL2`;
        if (p === normalizeAbsolute('sub~/')) return `${DATA_PREFIX}REL3`;
        if (p === normalizeAbsolute('docs\\nested\\pic.png')) return `${DATA_PREFIX}REL4`;
        if (p === normalizeAbsolute('a/C:/home.png')) return `${DATA_PREFIX}REL5`;
        if (p === normalizeAbsolute('unc\\\\')) return `${DATA_PREFIX}REL6`;
        return null;
      },
    }),
  });

  // 相对路径：唯一回退是 cwd 拼接，且必须命中拼接后的绝对路径
  assert.equal(await resolver.resolveMediaUrl('output/chart.png'), `${DATA_PREFIX}REL1`);
  assert.equal(await resolver.resolveMediaUrl('sub/'), `${DATA_PREFIX}REL2`, "以 '/' 结尾的相对路径不得被误判为绝对路径");
  assert.equal(await resolver.resolveMediaUrl('sub~/'), `${DATA_PREFIX}REL3`, "以 '~/' 结尾的相对路径不得被误判为 home 路径");
  assert.equal(await resolver.resolveMediaUrl('docs\\nested\\pic.png'), `${DATA_PREFIX}REL4`);
  assert.equal(await resolver.resolveMediaUrl('a/C:/home.png'), `${DATA_PREFIX}REL5`, '盘符只能出现在路径首部才算绝对路径');
  assert.equal(await resolver.resolveMediaUrl('unc\\\\'), `${DATA_PREFIX}REL6`, "以 '\\\\\\\\' 结尾的相对路径不得被误判为 UNC 绝对路径");

  // 绝对路径：cwd 拼接必须是非法回退，绝不能用拼接结果冒充真实文件
  const wrongJoinData = `${DATA_PREFIX}WRONGJOIN`;
  const absoluteAttempts = [];
  const absoluteState = baseState({
    activeSessionId: 'sess-abs',
    sessionCwds: { 'sess-abs': cwd },
  });
  for (const absolute of ['/abs/home.png', '~/home.png', '/home/user/Desktop/x.png']) {
    const wrongJoined = joinWorkspacePath(cwd, absolute);
    const scoped = createMediaResolver({
      getState: () => absoluteState,
      getGatewayClient: () => null,
      getDesktopApi: () => ({
        readFile: async (p) => {
          absoluteAttempts.push(p);
          if (p === wrongJoined) return wrongJoinData;
          return null;
        },
      }),
    });
    assert.equal(await scoped.resolveMediaUrl(absolute), null, `绝对路径 ${absolute} 不得回退到 cwd 拼接`);
  }
  for (const drive of ['C:/home.png', 'D:\\work\\pic.png']) {
    const wrongJoined = joinWorkspacePath(cwd, drive);
    const scoped = createMediaResolver({
      getState: () => absoluteState,
      getGatewayClient: () => null,
      getDesktopApi: () => ({
        readFile: async (p) => {
          absoluteAttempts.push(p);
          if (p === wrongJoined) return wrongJoinData;
          return null;
        },
      }),
    });
    assert.equal(await scoped.resolveMediaUrl(drive), null, `盘符绝对路径 ${drive} 不得回退到 cwd 拼接`);
  }
  assert.ok(absoluteAttempts.length > 0);
});

test('createMediaResolver: 伪协议片段与同源 http 不得被误判为相对路径', async () => {
  const cwd = '/ws';

  // 1. 路径中段出现的 data:/blob: 前缀仍属于相对路径 -> 必须允许 cwd 拼接
  const midProtoState = baseState({ gatewayUrl: '', activeSessionId: 'sess-proto', sessionCwds: { 'sess-proto': cwd } });
  const midProtoReads = [];
  const midProtoResolver = createMediaResolver({
    getState: () => midProtoState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        midProtoReads.push(p);
        if (p === joinWorkspacePath(cwd, 'sub/data:image/png.png')) return `${DATA_PREFIX}MID1`;
        if (p === joinWorkspacePath(cwd, 'sub/blob:obj.png')) return `${DATA_PREFIX}MID2`;
        return null;
      },
    }),
  });
  assert.equal(await midProtoResolver.resolveMediaUrl('sub/data:image/png.png'), `${DATA_PREFIX}MID1`);
  assert.equal(await midProtoResolver.resolveMediaUrl('sub/blob:obj.png'), `${DATA_PREFIX}MID2`);

  // 2. 同源 http 资源属于绝对 URL -> 解析失败时必须返回 null，绝不拼成 cwd 下的伪路径
  const httpState = baseState({ gatewayUrl: 'https://gw.example.com', activeSessionId: 'sess-proto-http', sessionCwds: { 'sess-proto-http': cwd } });
  const httpUrl = 'https://gw.example.com/assets/remote.png';
  const httpResolver = createMediaResolver({
    getState: () => httpState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      httpProxy: async () => null,
      readFile: async (p) => (p === joinWorkspacePath(cwd, httpUrl) ? `${DATA_PREFIX}HTTPWRONG` : null),
    }),
  });
  assert.equal(await httpResolver.resolveMediaUrl(httpUrl), null, '同源 http 资源失败时不得回退为 cwd 伪路径');
});

test('createMediaResolver: file:// 盘符归一化必须保留原始相对结构', async () => {
  const attempts = [];
  const resolver = createMediaResolver({
    getState: () => baseState({ activeSessionId: 'sess-file', sessionCwds: {} }),
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        attempts.push(p);
        if (p === 'C:/win/pic.png') return `${DATA_PREFIX}DRIVE`;
        if (p === '/sub/C:/nested.png') return `${DATA_PREFIX}NESTED`;
        return null;
      },
    }),
  });

  assert.equal(await resolver.resolveMediaUrl('file:///C:/win/pic.png'), `${DATA_PREFIX}DRIVE`);
  assert.ok(attempts.includes('C:/win/pic.png'), 'Windows 盘符 file:// 必须去掉前缀斜杠后读取');

  assert.equal(await resolver.resolveMediaUrl('file:///sub/C:/nested.png'), `${DATA_PREFIX}NESTED`);
  assert.ok(attempts.includes('/sub/C:/nested.png'), '非首部盘符必须保留完整 POSIX 结构，不得被截断');
  assert.equal(attempts.includes('sub/C:/nested.png'), false, '盘符切片只允许发生在路径首部');
});

test('createMediaResolver: 大写 WSS 网关必须与同域 https 资源判定同源并走鉴权代理', async () => {
  const proxyCalls = [];
  const state = baseState({
    gatewayUrl: 'WSS://GW.EXAMPLE.COM/ws',
    activeSessionId: 'sess-wss',
    sessionCwds: {},
  });
  const resolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      httpProxy: async ({ path: endpoint }) => {
        proxyCalls.push(endpoint);
        return { dataUrl: `${DATA_PREFIX}WSSUP` };
      },
    }),
  });

  const resolved = await resolver.resolveMediaUrl('https://gw.example.com/api/files/read?path=shot.png');
  assert.equal(resolved, `${DATA_PREFIX}WSSUP`, '大写 WSS:// 与 https 同域资源必须走鉴权代理');
  assert.equal(proxyCalls.length, 1);
});

test('createMediaResolver: 显式 scope 的网关/URL/session 优先级与缓存键隔离', async () => {
  const calls = [];
  const state = baseState({
    gatewayUrl: 'https://state-gw.example.com',
    activeGatewayId: 'gw-state',
    activeFocus: { type: 'session', sessionId: 'sess-scope', gatewayId: 'gw-state' },
    activeSessionId: 'sess-scope',
    profileName: 'default',
    sessionCwds: {},
  });
  const resolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gw) => {
      if (gw === 'gw-state') return 'https://state-gw.example.com';
      if (gw === 'gw-scope') return 'https://scope-a.example.com';
      if (gw === 'gw1') return 'https://gw1.example.com';
      return '';
    },
    getDesktopApi: () => ({
      httpProxy: async ({ baseUrl, path: endpoint }) => {
        calls.push({ baseUrl, endpoint });
        return { dataUrl: `${DATA_PREFIX}SCOPE` };
      },
    }),
  });

  // 1. scope 只给 gatewayUrl：必须完全忽略 state.activeFocus 的网关
  calls.length = 0;
  assert.equal(await resolver.resolveMediaUrl('/scoped/pic.png', { gatewayUrl: 'https://scope-b.example.com' }), `${DATA_PREFIX}SCOPE`);
  assert.equal(calls[0].baseUrl, 'https://scope-b.example.com', '显式 scope.gatewayUrl 必须优先于 state 焦点网关');

  // 2. scope 只给 gatewayId 且该网关 URL 为空：必须回退 scope.gatewayUrl
  calls.length = 0;
  assert.equal(
    await resolver.resolveMediaUrl('/scoped/pic2.png', { gatewayId: 'gw-empty', gatewayUrl: 'https://scope-c.example.com' }),
    `${DATA_PREFIX}SCOPE`,
  );
  assert.equal(calls[0].baseUrl, 'https://scope-c.example.com', 'scope.gatewayId 无 URL 时必须回退 scope.gatewayUrl');

  // 3. scope 只给 gatewayId：缺失 gatewayUrl 字段必须安全短路而不是抛错
  calls.length = 0;
  assert.equal(await resolver.resolveMediaUrl('/scoped/pic3.png', { gatewayId: 'gw-scope' }), `${DATA_PREFIX}SCOPE`);
  assert.equal(calls[0].baseUrl, 'https://scope-a.example.com');

  // 4. 无 scope 且 activeFocus 缺失：必须回落到 activeGatewayId 的网关
  calls.length = 0;
  state.activeFocus = undefined;
  assert.equal(
    await resolver.resolveMediaUrl('https://state-gw.example.com/api/files/read?path=no-focus.png'),
    `${DATA_PREFIX}SCOPE`,
  );
  assert.equal(calls[0].baseUrl, 'https://state-gw.example.com', 'activeFocus 缺失时必须以 activeGatewayId 解析网关');
  state.activeFocus = { type: 'session', sessionId: 'sess-scope', gatewayId: 'gw-state' };

  // 5. 缓存键必须同时包含 profile / session / scopeAnchor，任一维度变化都必须重新拉取
  calls.length = 0;
  const scopedUrl = '/scoped/cache.png';
  await resolver.resolveMediaUrl(scopedUrl, { gatewayId: 'gw1', profile: 'alpha', sessionId: 's1' });
  await resolver.resolveMediaUrl(scopedUrl, { gatewayId: 'gw1', profile: 'alpha', sessionId: 's1' });
  assert.equal(calls.length, 1, '完全相同的 scope 必须命中缓存');
  assert.ok(calls[0].endpoint.includes('profile=alpha'));
  assert.ok(calls[0].endpoint.includes('session_id=s1'));

  await resolver.resolveMediaUrl(scopedUrl, { gatewayId: 'gw1', profile: 'beta', sessionId: 's1' });
  assert.equal(calls.length, 2, 'profile 变化必须隔离缓存条目');
  assert.ok(calls[1].endpoint.includes('profile=beta'));

  await resolver.resolveMediaUrl(scopedUrl, { gatewayId: 'gw1', profile: 'alpha', sessionId: 's2' });
  assert.equal(calls.length, 3, 'session 变化必须隔离缓存条目');
  assert.ok(calls[2].endpoint.includes('session_id=s2'));

  // 6. gatewayId 与 gatewayUrl 表达同一网关时仍是不同 scopeAnchor，必须分别缓存
  await resolver.resolveMediaUrl(scopedUrl, { gatewayUrl: 'https://gw1.example.com' });
  assert.equal(calls.length, 4, 'scopeAnchor 必须区分 gatewayId 与 gatewayUrl 两种表达');
  await resolver.resolveMediaUrl(scopedUrl, { gatewayUrl: 'https://gw1.example.com' });
  assert.equal(calls.length, 4, '同一 gatewayUrl scope 必须命中缓存');

  // 7. scope 未提供 sessionId 时必须回落到 state.activeSessionId
  calls.length = 0;
  await resolver.resolveMediaUrl('/scoped/session-fallback.png', { gatewayId: 'gw1' });
  assert.ok(calls[0].endpoint.includes('session_id=sess-scope'), 'scope 缺省 sessionId 时必须回落 state.activeSessionId');

  // 8. scope 显式 sessionId='' 时不得回落 state.activeSessionId
  calls.length = 0;
  await resolver.resolveMediaUrl('/scoped/session-empty.png', { gatewayId: 'gw1', sessionId: '' });
  assert.equal(calls[0].endpoint.includes('session_id='), false, "scope.sessionId='' 必须表达“无会话”而不是回落当前会话");
});

test('createMediaResolver: 非音频相对路径的两段式回退与安全结果判定', async () => {
  const cwd = '/ws';
  const state = baseState({
    activeSessionId: 'sess-fallback',
    sessionCwds: { 'sess-fallback': cwd },
    artifacts: [],
  });

  // 1. 直接读取结果为不安全文本 -> 必须回退 cwd 拼接后的安全结果
  const joinOnlyState = baseState({ activeSessionId: 'sess-join-only', sessionCwds: { 'sess-join-only': cwd } });
  const joinOnly = createMediaResolver({
    getState: () => joinOnlyState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === 'notes/link.txt') return 'plain unsafe text';
        if (p === joinWorkspacePath(cwd, 'notes/link.txt')) return 'https://joined.example.com/ok.txt';
        return null;
      },
    }),
  });
  assert.equal(
    await joinOnly.resolveMediaUrl('notes/link.txt'),
    'https://joined.example.com/ok.txt',
    '非音频相对路径直接读取不安全时必须回退 cwd 拼接',
  );

  // 2. 直接读取已安全 -> 绝不允许拼接结果覆盖
  const directWins = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === 'notes/direct.txt') return 'https://direct.example.com/ok.txt';
        if (p === joinWorkspacePath(cwd, 'notes/direct.txt')) return 'https://joined.example.com/override.txt';
        return null;
      },
    }),
  });
  assert.equal(
    await directWins.resolveMediaUrl('notes/direct.txt'),
    'https://direct.example.com/ok.txt',
    '直接读取已安全时不得再执行 cwd 拼接回退',
  );

  // 3. 唯一 known 绝对路径命中 -> 不得再用 cwd 拼接覆盖
  const knownState = baseState({
    activeSessionId: 'sess-known',
    sessionCwds: { 'sess-known': cwd },
    artifacts: [{ name: '/elsewhere/deep/link3.txt' }],
  });
  const knownWins = createMediaResolver({
    getState: () => knownState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === '/elsewhere/deep/link3.txt') return 'plain unsafe text';
        if (p === joinWorkspacePath(cwd, 'link3.txt')) return 'https://joined.example.com/known-override.txt';
        return null;
      },
    }),
  });
  assert.equal(
    await knownWins.resolveMediaUrl('link3.txt'),
    null,
    '命中唯一 known 绝对路径后不得回退到 cwd 拼接伪造安全结果',
  );

  // 4. 图片分支同样遵守「直接读取优先、拼接兜底、known 命中后禁止覆盖」
  const imageDirect = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === 'img/preview.png') return `${DATA_PREFIX}IMG-DIRECT`;
        if (p === joinWorkspacePath(cwd, 'img/preview.png')) return `${DATA_PREFIX}IMG-JOINED`;
        return null;
      },
    }),
  });
  assert.equal(await imageDirect.resolveMediaUrl('img/preview.png'), `${DATA_PREFIX}IMG-DIRECT`);

  const imageJoin = createMediaResolver({
    getState: () => baseState({ activeSessionId: 'sess-img-join', sessionCwds: { 'sess-img-join': cwd } }),
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === joinWorkspacePath(cwd, 'img/fallback.png')) return `${DATA_PREFIX}IMG-FALLBACK`;
        return null;
      },
    }),
  });
  assert.equal(await imageJoin.resolveMediaUrl('img/fallback.png'), `${DATA_PREFIX}IMG-FALLBACK`);

  const imageKnown = createMediaResolver({
    getState: () => baseState({
      activeSessionId: 'sess-img-known',
      sessionCwds: { 'sess-img-known': cwd },
      artifacts: [{ name: '/elsewhere/deep/known.png' }],
    }),
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === '/elsewhere/deep/known.png') return '';
        if (p === joinWorkspacePath(cwd, 'known.png')) return `${DATA_PREFIX}IMG-KNOWN-OVERRIDE`;
        return null;
      },
    }),
  });
  assert.equal(await imageKnown.resolveMediaUrl('known.png'), null, 'known 命中后图片分支同样不得用 cwd 拼接覆盖');
});

test('createMediaResolver: 绝对路径不得参与 knownFiles 唯一后缀匹配', async () => {
  const state = baseState({
    activeSessionId: 'sess-abs-known',
    sessionCwds: {},
    artifacts: [{ name: '/other/x/a.png' }],
  });
  const resolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === '/x/a.png') return `${DATA_PREFIX}DIRECT-ABS`;
        if (p === '/other/x/a.png') return `${DATA_PREFIX}KNOWN-ABS`;
        return null;
      },
    }),
  });
  assert.equal(
    await resolver.resolveMediaUrl('/x/a.png'),
    `${DATA_PREFIX}DIRECT-ABS`,
    '绝对路径必须直接读取，绝不能被 knownFiles 后缀匹配改写成其他文件',
  );
});

test('createMediaResolver: read_file 触达路径与 artifacts 是相对路径唯一匹配的来源', async () => {
  const cwd = '/ws';
  const readOnlyState = baseState({
    activeSessionId: 'sess-readonly',
    sessionCwds: { 'sess-readonly': cwd },
    messages: [
      {
        id: 'm-read',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 't-read', name: 'read_file', args: JSON.stringify({ path: '/deep/read/only.png' }) }],
      },
    ],
  });
  const readOnly = createMediaResolver({
    getState: () => readOnlyState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === '/deep/read/only.png') return `${DATA_PREFIX}TOUCHED`;
        if (p === joinWorkspacePath(cwd, 'only.png')) return `${DATA_PREFIX}JOINED-ONLY`;
        return null;
      },
    }),
  });
  assert.equal(
    await readOnly.resolveMediaUrl('only.png'),
    `${DATA_PREFIX}TOUCHED`,
    '只被 read_file 触达的文件必须参与相对路径唯一匹配',
  );

  const artifactState = baseState({
    activeSessionId: 'sess-artifact',
    sessionCwds: { 'sess-artifact': cwd },
    messages: [],
    artifacts: [{ name: '/art/only/chart.png' }],
  });
  const artifactOnly = createMediaResolver({
    getState: () => artifactState,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        if (p === '/art/only/chart.png') return `${DATA_PREFIX}ARTIFACT`;
        if (p === joinWorkspacePath(cwd, 'chart.png')) return `${DATA_PREFIX}JOINED-ARTIFACT`;
        return null;
      },
    }),
  });
  assert.equal(
    await artifactOnly.resolveMediaUrl('chart.png'),
    `${DATA_PREFIX}ARTIFACT`,
    'artifacts 名称必须参与相对路径唯一匹配',
  );
});

test('createMediaResolver: 图片路径必须走预览通道而不是通用读文件通道', async () => {
  const proxyPaths = [];
  const state = baseState({ gatewayUrl: 'https://gw.example.com', activeSessionId: 'sess-preview', sessionCwds: {} });
  const resolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      httpProxy: async ({ path: endpoint }) => {
        proxyPaths.push(endpoint);
        return { dataUrl: `${DATA_PREFIX}PREVIEW` };
      },
    }),
  });
  assert.equal(await resolver.resolveMediaUrl('/out/photo.png?v=1#frag'), `${DATA_PREFIX}PREVIEW`);
  assert.ok(
    proxyPaths.some((p) => p.includes('/api/fs/download') || p.includes('read-data-url')),
    '带 query/大小写扩展名的图片必须走预览通道（detectPreviewAssetMime 前必须剥离 query 并小写）',
  );
  assert.equal(
    proxyPaths.some((p) => p.includes('read-text')),
    false,
    '图片路径不得回落到通用文本读文件通道 /api/fs/read-text',
  );
});

test('createMediaResolver: LRU 满 64 条后退化必须淘汰最旧条目', async () => {
  let proxyCalls = 0;
  const state = baseState({ activeSessionId: 'sess-lru', sessionCwds: {} });
  const resolver = createMediaResolver({
    getState: () => state,
    getGatewayClient: () => null,
    getDesktopApi: () => ({
      readFile: async (p) => {
        proxyCalls += 1;
        return `${DATA_PREFIX}${p}`;
      },
    }),
  });

  for (let i = 0; i < 64; i += 1) {
    assert.equal(await resolver.resolveMediaUrl(`/lru/pic-${i}.png`), `${DATA_PREFIX}/lru/pic-${i}.png`);
  }
  assert.equal(proxyCalls, 64);

  // 第 65 条写入必须淘汰最旧条目：再次访问 pic-0 必须重新读取
  await resolver.resolveMediaUrl('/lru/pic-64.png');
  const beforeReRead = proxyCalls;
  await resolver.resolveMediaUrl('/lru/pic-0.png');
  assert.equal(proxyCalls, beforeReRead + 1, 'LRU 满额后必须淘汰最旧条目并重新读取');
});

test('createSessionKnownFilesResolver: 缓存签名必须对 toolCall 可变字段与附件预览敏感', () => {
  const attachments = [{ id: 'att-1', name: 'snap.png', path: '/out/snap.png', previewUrl: 'data:image/png;base64,AA==' }];
  const messages = [
    {
      id: 'm-sig',
      role: 'assistant',
      content: 'stable content',
      toolCalls: [
        {
          id: 't-sig',
          name: 'write_file',
          status: 'done',
          args: JSON.stringify({ path: '/out/tool-sig.ts' }),
          output: 'one',
          imagePath: '/out/tool-sig.png',
          inlineDiff: '@@',
        },
      ],
      attachments,
    },
  ];
  const resolveKnownFiles = createSessionKnownFilesResolver(() => messages);

  const first = resolveKnownFiles();
  assert.ok(first.includes('/out/tool-sig.ts'));

  messages[0].toolCalls[0].output = 'two-two';
  const afterOutput = resolveKnownFiles();
  assert.notEqual(afterOutput, first, 'toolCall.output 长度变化必须使缓存失效');

  messages[0].toolCalls[0].args = JSON.stringify({ path: '/out/tool-sig.ts', note: 'longer args' });
  const afterArgs = resolveKnownFiles();
  assert.notEqual(afterArgs, afterOutput, 'toolCall.args 长度变化必须使缓存失效');

  messages[0].toolCalls[0].imagePath = '/out/tool-sig-new.png';
  const afterImage = resolveKnownFiles();
  assert.notEqual(afterImage, afterArgs, 'toolCall.imagePath 变化必须使缓存失效');

  messages[0].toolCalls[0].inlineDiff = '@@ -1 +1 @@';
  const afterDiff = resolveKnownFiles();
  assert.notEqual(afterDiff, afterImage, 'toolCall.inlineDiff 长度变化必须使缓存失效');

  messages[0].attachments[0].previewUrl = 'data:image/png;base64,BBBB';
  const afterAttachment = resolveKnownFiles();
  assert.notEqual(afterAttachment, afterDiff, 'attachment.previewUrl 变化必须使缓存失效');

  // 全部字段未变时必须复用同一缓存引用
  assert.equal(resolveKnownFiles(), afterAttachment, '签名未变时必须复用缓存数组引用');
});

test('createSessionDeliverableCoordinator: 多网关消息过滤与成果物 gatewayId 透传', () => {
  const message = (id, gatewayId, path) => ({
    id,
    role: 'assistant',
    content: `MEDIA:${path}`,
    ...(gatewayId ? { gatewayId } : {}),
  });
  const buildCoordinator = (state) => createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => ({ async listDirectory() { return []; } }),
    onVerifiedPathsUpdated: () => {},
  });

  const makeState = (overrides = {}) => baseState({
    activeSessionId: 'sess-gw-filter',
    activeFocus: { type: 'session', sessionId: 'sess-gw-filter', gatewayId: 'gw-2' },
    activeGatewayId: 'gw-2',
    gatewayCount: 2,
    messages: [
      message('m1', 'gw-1', '/out/gw1.txt'),
      message('m2', 'gw-2', '/out/gw2.txt'),
      message('m3', undefined, '/out/shared.txt'),
    ],
    ...overrides,
  });

  const multi = buildCoordinator(makeState());
  const multiPaths = multi.getSessionDeliverables().map((d) => d.path).sort();
  assert.deepEqual(multiPaths, ['/out/gw2.txt', '/out/shared.txt'], '多网关下必须过滤掉非当前网关消息的成果物');
  const gw2Item = multi.getSessionDeliverables().find((d) => d.path === '/out/gw2.txt');
  assert.equal(gw2Item?.gatewayId, 'gw-2', '成果物必须透传消息所属 gatewayId');

  // gatewayCount 缺省（<=1）时不做网关过滤
  const single = buildCoordinator(makeState({ gatewayCount: undefined }));
  assert.deepEqual(
    single.getSessionDeliverables().map((d) => d.path).sort(),
    ['/out/gw1.txt', '/out/gw2.txt', '/out/shared.txt'],
    'gatewayCount 缺省时不得按网关过滤消息',
  );

  // gatewayCount=2 但没有焦点网关时不做过滤
  const noFocus = buildCoordinator(makeState({ activeFocus: undefined, activeGatewayId: undefined }));
  assert.deepEqual(
    noFocus.getSessionDeliverables().map((d) => d.path).sort(),
    ['/out/gw1.txt', '/out/gw2.txt', '/out/shared.txt'],
    '无焦点网关时不得过滤（否则会丢历史成果物）',
  );
});

test('createSessionDeliverableCoordinator: 作用域键必须随网关/档案/会话视口变化而失效缓存', () => {
  const state = baseState({
    gatewayUrl: 'https://gw-a.example.com',
    profileName: 'default',
    activeSessionId: 'sess-scope-key',
    messages: [
      {
        id: 'm-scope',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 't-scope', name: 'write_file', args: JSON.stringify({ path: '/out/scope-key.ts' }) }],
      },
    ],
  });
  const coordinator = createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => ({ async listDirectory() { return []; } }),
    onVerifiedPathsUpdated: () => {},
  });

  const first = coordinator.getSessionDeliverables();
  assert.equal(coordinator.getSessionDeliverables(), first, '状态未变时必须复用缓存');

  state.gatewayUrl = 'https://gw-b.example.com';
  const afterGatewayUrl = coordinator.getSessionDeliverables();
  assert.notEqual(afterGatewayUrl, first, 'gatewayUrl 变化必须使成果物缓存失效');

  state.profileName = 'arch';
  const afterProfile = coordinator.getSessionDeliverables();
  assert.notEqual(afterProfile, afterGatewayUrl, 'profileName 变化必须使成果物缓存失效');

  state.activeFocus = { type: 'session', sessionId: 'sess-scope-key', gatewayId: 'gw-z' };
  const afterFocus = coordinator.getSessionDeliverables();
  assert.notEqual(afterFocus, afterProfile, '焦点网关变化必须使成果物缓存失效');

  state.activeSessionId = 'sess-scope-other';
  const afterSession = coordinator.getSessionDeliverables();
  assert.notEqual(afterSession, afterFocus, '会话视口变化必须使成果物缓存失效');
});

test('createSessionDeliverableCoordinator: 核验批次去重与幂等通知', async () => {
  let updates = 0;
  const listCalls = [];
  const state = baseState({
    activeSessionId: 'sess-verify',
    gatewayUrl: '',
    profileName: 'default',
    sessionCwds: { 'sess-verify': '/opt/ws' },
    messages: [
      {
        id: 'm-verify',
        role: 'assistant',
        content: 'MEDIA:/opt/ws/out/timeline.png',
      },
    ],
  });
  const coordinator = createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => ({
      async listDirectory(dirPath) {
        listCalls.push(dirPath);
        if (dirPath === '/opt/ws/out') {
          return [{ name: 'timeline.png', path: '/opt/ws/out/timeline.png', isDirectory: false, modifiedAt: 1700000000000 }];
        }
        return [];
      },
    }),
    onVerifiedPathsUpdated: () => {
      updates += 1;
    },
  });

  coordinator.scheduleVerification();
  await flushMicrotasks();
  assert.deepEqual(listCalls, ['/opt/ws/out'], '同一父目录只允许一次目录列举');
  assert.equal(coordinator.getSessionDeliverables()[0]?.modifiedAt, 1700000000000);
  assert.equal(updates, 1, '首次核验到新路径必须通知一次');

  // 再次调度：probedKeys 去重，不得重复列举
  coordinator.scheduleVerification();
  await flushMicrotasks();
  assert.equal(listCalls.length, 1, '已探测过的候选路径绝不允许重复列举');
  assert.equal(updates, 1);

  // 消息条数变化会重置探测集合：候选重新核验，但已验证路径不得重复通知
  state.messages.push({ id: 'm-verify-2', role: 'assistant', content: '没有新文件' });
  coordinator.scheduleVerification();
  await flushMicrotasks();
  assert.equal(updates, 1, '重复核验到同一路径时绝不允许再次通知宿主');
  assert.equal(coordinator.getSessionDeliverables()[0]?.modifiedAt, 1700000000000, '已验证时间元数据必须保持幂等');
});

test('createSessionDeliverableCoordinator: 初始已核验 / 子代理集合必须为空数组引用，不得残留占位值', () => {
  const state = baseState({ activeSessionId: 'sess-init', sessionCwds: {} });
  const coordinator = createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => undefined,
    onVerifiedPathsUpdated: () => {},
  });

  assert.deepEqual(coordinator.getVerifiedPaths(), [], '初始已验证路径必须为空');
  assert.deepEqual(coordinator.getSubagentWrittenPaths(), [], '未接线子代理路径时必须返回空集合');
  assert.deepEqual(coordinator.getSessionDeliverables(), [], '空会话不得凭空产出成果物');
});

test('createMediaResolver: 网关解析优先级与 scopeAnchor 缓存维度边界', async () => {
  // 1. 焦点网关优先于 activeGatewayId（activeFocus 存在时必须以其为真值源）
  const precedenceCalls = [];
  const precedenceState = baseState({
    gatewayUrl: '',
    activeGatewayId: 'gw-b',
    activeFocus: { type: 'session', sessionId: 'sess-precedence', gatewayId: 'gw-a' },
    activeSessionId: 'sess-precedence',
    sessionCwds: {},
  });
  const precedenceResolver = createMediaResolver({
    getState: () => precedenceState,
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gw) => {
      if (gw === 'gw-a') return 'https://gw-a.example.com';
      if (gw === 'gw-b') return 'https://gw-b.example.com';
      return '';
    },
    getDesktopApi: () => ({
      httpProxy: async ({ baseUrl }) => {
        precedenceCalls.push(baseUrl);
        return { dataUrl: `${DATA_PREFIX}PRECEDENCE` };
      },
    }),
  });
  assert.equal(
    await precedenceResolver.resolveMediaUrl('https://gw-a.example.com/api/files/read?path=x.png'),
    `${DATA_PREFIX}PRECEDENCE`,
    'activeFocus.gatewayId 必须优先于 activeGatewayId 参与同源判定',
  );
  assert.equal(precedenceCalls[0], 'https://gw-a.example.com');

  // 2. scope 只带 profile 时必须回落 state 焦点网关，而不是误判为显式网关 scope
  const profileOnlyCalls = [];
  const profileOnlyResolver = createMediaResolver({
    getState: () => precedenceState,
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gw) => (gw === 'gw-a' ? 'https://gw-a.example.com' : ''),
    getDesktopApi: () => ({
      httpProxy: async ({ baseUrl, path: endpoint }) => {
        profileOnlyCalls.push({ baseUrl, endpoint });
        return { dataUrl: `${DATA_PREFIX}PROFILE-ONLY` };
      },
    }),
  });
  assert.equal(
    await profileOnlyResolver.resolveMediaUrl('https://gw-a.example.com/api/files/read?path=profile.png', { profile: 'arch' }),
    `${DATA_PREFIX}PROFILE-ONLY`,
    '仅带 profile 的 scope 不得剥夺网关同源代理能力',
  );
  assert.equal(profileOnlyCalls.length, 1);

  // 3. scopeAnchor 必须区分 gatewayId 与 gatewayUrl 两种等价表达
  const anchorCalls = [];
  const anchorState = baseState({ gatewayUrl: '', activeSessionId: 'sess-anchor', sessionCwds: {} });
  const anchorResolver = createMediaResolver({
    getState: () => anchorState,
    getGatewayClient: () => null,
    getGatewayUrlForGateway: (gw) => (gw === 'gw1' ? 'https://gw1.example.com' : ''),
    getDesktopApi: () => ({
      httpProxy: async ({ baseUrl, path: endpoint }) => {
        anchorCalls.push({ baseUrl, endpoint });
        return { dataUrl: `${DATA_PREFIX}ANCHOR` };
      },
    }),
  });
  await anchorResolver.resolveMediaUrl('/anchor/pic.png', { gatewayId: 'gw1', profile: 'alpha', sessionId: 's1' });
  assert.equal(anchorCalls.length, 1);
  await anchorResolver.resolveMediaUrl('/anchor/pic.png', {
    gatewayUrl: 'https://gw1.example.com',
    profile: 'alpha',
    sessionId: 's1',
  });
  assert.equal(anchorCalls.length, 2, 'scopeAnchor 必须区分 gatewayId 与 gatewayUrl，避免跨网关缓存串台');

  // 4. 未接线 getGatewayUrlForGateway 时显式 gatewayId scope 必须安全降级
  const noUrlResolver = createMediaResolver({
    getState: () => baseState({ activeSessionId: 'sess-no-url', sessionCwds: {} }),
    getGatewayClient: () => null,
    getDesktopApi: () => ({ readFile: async () => null }),
  });
  await assert.doesNotReject(
    () => noUrlResolver.resolveMediaUrl('/no-url/pic.png', { gatewayId: 'gw-missing' }),
    '未接线 getGatewayUrlForGateway 时不得抛错',
  );
  assert.equal(await noUrlResolver.resolveMediaUrl('/no-url/pic.png', { gatewayId: 'gw-missing' }), null);
});

test('createSessionDeliverableCoordinator: 透传时间戳、过滤外链协议、限制重试次数与保留已合并 fileModifiedTimes', async () => {
  const probedDirs = [];
  let returnMtime = false;
  let updates = 0;

  const state = baseState({
    activeSessionId: 'sess-deliv-meta',
    sessionCwds: { 'sess-deliv-meta': '/opt/ws' },
    messages: [
      {
        id: 'm1',
        role: 'assistant',
        rawTimestamp: 1700000200000,
        content: [
          'MEDIA:http://cdn.example.com/a.png',
          'MEDIA:https://cdn.example.com/b.png',
          'MEDIA:data:image/png;base64,AAAA',
          'MEDIA:/opt/ws/out/blob:inside.png',
          'MEDIA:/opt/ws/out/first.png',
        ].join('\n'),
      },
      {
        id: 'm2',
        role: 'assistant',
        timestamp: '15:40',
        content: 'MEDIA:/opt/ws/out/label.png',
      },
    ],
  });

  let listCalls = 0;
  const origWarn = console.warn;
  console.warn = () => {};
  const coord = createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => ({
      async listDirectory(dirPath) {
        probedDirs.push(dirPath);
        listCalls += 1;
        if (listCalls === 1) throw new Error('transient error');
        if (dirPath === '/opt/ws/another') {
          return [{ name: 'third.png', path: `${dirPath}/third.png`, isDirectory: false, modifiedAt: 1700000666000 }];
        }
        return [
          { name: 'first.png', path: `${dirPath}/first.png`, isDirectory: false, modifiedAt: 1700000555000 },
          { name: 'label.png', path: `${dirPath}/label.png`, isDirectory: false, modifiedAt: 0 },
        ];
      },
    }),
    onVerifiedPathsUpdated: () => {
      updates += 1;
    },
  });

  try {
    // 1. 透传 rawTimestamp / timestamp
    const initialItems = coord.getSessionDeliverables();
    assert.equal(initialItems.find((d) => d.path === '/opt/ws/out/first.png')?.modifiedAt, 1700000200000);
    assert.equal(initialItems.find((d) => d.path === '/opt/ws/out/label.png')?.timestampLabel, '15:40');

    // 2. 第 1 次失败（不缓存空结果），第 2 次重试拿到 mtime（过滤外链后只扫 /opt/ws/out）
    coord.scheduleVerification();
    await flushMicrotasks();
    assert.deepEqual(probedDirs, ['/opt/ws/out']);
    assert.equal(updates, 0);

    coord.scheduleVerification();
    await flushMicrotasks();
    assert.equal(probedDirs.length, 2);
    assert.equal(updates, 1);
    assert.equal(coord.getSessionDeliverables().find((d) => d.path === '/opt/ws/out/first.png')?.modifiedAt, 1700000555000);

    // 3. 第 3 次调度：msgCount 变化，first.png 已有 fileModifiedTimes（含非规范别名命中 fileModifiedTimes[k]）且 label.png 已达 2 次重试上限；新文件进入 another 目录合并保留旧 fileModifiedTimes
    state.messages.push({ id: 'm3', role: 'assistant', content: 'MEDIA:/opt/ws/another/third.png\nMEDIA:/opt/ws//out/first.png' });
    coord.scheduleVerification();
    await flushMicrotasks();
    assert.deepEqual(probedDirs, ['/opt/ws/out', '/opt/ws/out', '/opt/ws/another']);
    assert.equal(coord.getSessionDeliverables().find((d) => d.path === '/opt/ws/out/first.png')?.modifiedAt, 1700000555000);
    assert.equal(coord.getSessionDeliverables().find((d) => d.path === '/opt/ws/another/third.png')?.modifiedAt, 1700000666000);
  } finally {
    console.warn = origWarn;
  }
});

test('createSessionDeliverableCoordinator: blob:/data: 仅在前缀跳过，已知 fileModifiedTimes[k] 的别名不再重复探测、切会话重置且跨目录保留旧 mtime', async () => {
  const probedDirs = [];
  const state = baseState({
    activeSessionId: 'sess-alias-dedup',
    sessionCwds: { 'sess-alias-dedup': '/opt/ws', 'sess-next': '/opt/ws' },
    messages: [
      { id: 'm1', role: 'assistant', rawTimestamp: 1700000100000, content: 'MEDIA:C:\\ws\\dir\\win.png\nMEDIA:/opt/ws/dir/blob:local.png' },
    ],
  });
  const coord = createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => ({
      async listDirectory(dirPath) {
        probedDirs.push(dirPath);
        if (dirPath === '/opt/ws/dir2') {
          return [{ name: 'b.png', path: `${dirPath}/b.png`, isDirectory: false, modifiedAt: 1700000999000 }];
        }
        if (dirPath === 'C:/ws/dir') {
          return [{ name: 'win.png', path: 'C:/ws/dir/win.png', isDirectory: false, modifiedAt: 1700000777000 }];
        }
        if (dirPath === '/opt/ws/next') {
          return [{ name: 'n.png', path: '/opt/ws/next/n.png', isDirectory: false, modifiedAt: 1700000555000 }];
        }
        return [{ name: 'blob:local.png', path: `${dirPath}/blob:local.png`, isDirectory: false, modifiedAt: 1700000888000 }];
      },
    }),
    onVerifiedPathsUpdated: () => {},
  });
  coord.scheduleVerification();
  await flushMicrotasks();
  assert.deepEqual(probedDirs, ['/opt/ws/dir', 'C:/ws/dir']);

  // 触发第二次同消息（不增减 messages.length）：C:\ws\dir\win.png 的 p !== k，fileModifiedTimes[k] 已存在而 fileModifiedTimes[p] 为空；同时新增 dir2/b.png 确保合并 nextTimes 时保留旧 mtime
  state.messages.push({ id: 'm2', role: 'assistant', content: 'MEDIA:/opt/ws/dir2/b.png' });
  coord.scheduleVerification();
  await flushMicrotasks();
  assert.deepEqual(probedDirs, ['/opt/ws/dir', 'C:/ws/dir', '/opt/ws/dir2']);
  const delivs = coord.getSessionDeliverables();
  assert.equal(delivs.find((d) => d.path === '/opt/ws/dir/blob:local.png')?.modifiedAt, 1700000888000);
  assert.equal(delivs.find((d) => d.path === '/opt/ws/dir2/b.png')?.modifiedAt, 1700000999000);

  // 切到只有 1 条消息（长度=1，先重设 messages=[1] 再切回 1 条消息但不同作用域）必须重置 probedMsgCount / prevDelivScope / cachedDeliverables
  state.messages = [{ id: 'm-s1', role: 'assistant', content: 'MEDIA:/opt/ws/next/n.png' }];
  state.activeFocus = { type: 'session', sessionId: 'sess-next' };
  state.activeSessionId = 'sess-next';
  const beforeSwitchLen = probedDirs.length;
  coord.scheduleVerification();
  await flushMicrotasks();
  assert.equal(probedDirs.length, beforeSwitchLen + 1);
  assert.equal(coord.getSessionDeliverables()[0]?.path, '/opt/ws/next/n.png');
  // 同作用域仅 1 条消息后再清到无缓存空消息
  state.messages = [{ id: 'm-s2', role: 'assistant', content: 'plain' }];
  state.activeFocus = { type: 'session', sessionId: 'sess-alias-dedup' };
  state.activeSessionId = 'sess-alias-dedup';
  assert.deepEqual(coord.getSessionDeliverables(), []);

  // clear() 必须将 probedMsgCount 重置为 -1（而非 +1）并清空 prevDelivScope / cachedDeliverables：
  // 先探测 1 条失败消息两次耗尽配额（2 次上限），clear() 后保持 messages.length === 1 仍能立即重探
  let probeHitsAfterClear = 0;
  const clearCoord = createSessionDeliverableCoordinator({
    getState: () => state,
    getDesktopApi: () => ({
      async listDirectory(dirPath) {
        if (dirPath === '/opt/ws/clear') probeHitsAfterClear += 1;
        return [];
      },
    }),
    onVerifiedPathsUpdated: () => {},
  });
  state.messages = [{ id: 'm-clr', role: 'assistant', content: 'MEDIA:/opt/ws/clear/miss.png' }];
  clearCoord.scheduleVerification();
  await flushMicrotasks();
  assert.equal(probeHitsAfterClear, 1, 'verifier 目录缓存命中期间不重扫磁盘');
  assert.equal(clearCoord.getSessionDeliverables()[0]?.path, '/opt/ws/clear/miss.png');
  clearCoord.clear();
  clearCoord.scheduleVerification();
  await flushMicrotasks();
  assert.equal(probeHitsAfterClear, 2, 'clear() 清空缓存并重置 probedMsgCount=-1 后即使长度同为 1 也应重新探测');
});
