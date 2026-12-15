import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildSlotDefaultWsUrl, GatewayConnectionPool } from '@hermes-flux/core';
import { extractCookieHeader } from '../../dist/main/cookieHeader.mjs';

/**
 * WebSocket 重连换票与 Cookie 解析行为测试 + 宿主接线守卫
 *
 * 【设计意图 (Why)】
 *   验证两层保证：1) extractCookieHeader 与 GatewayConnectionPool / buildSlotDefaultWsUrl 在真实输入、
 *   代际失效、鉴权失败下的可执行行为；2) renderer / preload / ipc 的接线未被误删。
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const multiGwRuntimePath = path.resolve(__dirname, '../../src/renderer/gateway/multiGatewayRuntime.ts');
const gatewayDispatchPath = path.resolve(__dirname, '../../src/renderer/gateway/gatewayEventDispatcher.ts');
const rendererSource = [
  readFileSync(path.resolve(__dirname, '../../src/renderer/index.ts'), 'utf8'),
  existsSync(gatewayDispatchPath) ? readFileSync(gatewayDispatchPath, 'utf8') : '',
  existsSync(multiGwRuntimePath) ? readFileSync(multiGwRuntimePath, 'utf8') : '',
].join('\n');
const preloadSource = readFileSync(
  path.resolve(__dirname, '../../src/preload/index.ts'),
  'utf8'
);
const ipcSource = readFileSync(
  path.resolve(__dirname, '../../src/main/ipc.ts'),
  'utf8'
);

test('WebSocket 握手、重连续期与 Cookie 提取行为测试', async (t) => {
  await t.test('extractCookieHeader 正确剥离多条 Cookie 属性并兼容降级 Header', () => {
    const multi = new Headers();
    multi.getSetCookie = () => [
      ' hermes_session_at=at_val ; Path=/; HttpOnly; SameSite=Lax ',
      'hermes_session_rt="rt_val"; Path=/; Secure',
      '  ',
    ];
    assert.equal(
      extractCookieHeader(multi),
      'hermes_session_at=at_val; hermes_session_rt="rt_val"',
      '必须保留完整的多条 name=value 并剥离属性与多余空格'
    );

    const legacy = new Headers({ 'set-cookie': 'sid=abc123; Path=/; HttpOnly' });
    legacy.getSetCookie = undefined;
    assert.equal(extractCookieHeader(legacy), 'sid=abc123', '无 getSetCookie 时降级分支也必须剥离属性');

    const empty = new Headers();
    assert.equal(extractCookieHeader(empty), '', '无 Set-Cookie 时返回空串');
  });

  await t.test('buildSlotDefaultWsUrl 正确转换协议、编码 ticket 并兼容 https 网关地址', () => {
    assert.equal(
      buildSlotDefaultWsUrl('https://gw.example.com:9119', 'a+b/c='),
      'wss://gw.example.com:9119/api/ws?ticket=a%2Bb%2Fc%3D'
    );
    assert.equal(
      buildSlotDefaultWsUrl('http://192.0.2.10:9119', 't1'),
      'ws://192.0.2.10:9119/api/ws?ticket=t1'
    );
  });

  await t.test('GatewayConnectionPool 在正常建连换票与 401 鉴权失败不自动重连时行为准确', async () => {
    let ticketSeq = 0;
    let shouldFailAuth = false;
    const pool = new GatewayConnectionPool({
      enableHeartbeat: false,
      enableLifecycleWake: false,
      authenticateGateway: async () =>
        shouldFailAuth
          ? { ok: false, authError: true, message: 'HTTP 401', latency: 10 }
          : { ok: true, message: 'ok', latency: 12, ticket: `fresh-${++ticketSeq}` },
      socketFactory: (url) => {
        const sock = {
          url,
          readyState: 0,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send(raw) {
            const f = JSON.parse(raw);
            if (f.id != null) {
              queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ jsonrpc: '2.0', id: f.id, result: { pong: true } }) }));
            }
          },
          close() {
            this.readyState = 3;
            this.onclose?.({ code: 1000, reason: 'closed' });
          },
        };
        queueMicrotask(() => {
          sock.readyState = 1;
          sock.onopen?.();
        });
        return sock;
      },
    });
    try {
      pool.addGateway({ id: 'gw-1', name: 'G1', url: 'http://192.0.2.10:9119', enabled: true, routeKind: 'direct' });
      const ok1 = await pool.connectGateway('gw-1');
      assert.equal(ok1, true);
      assert.equal(pool.getSlot('gw-1')?.ticket, 'fresh-1');

      shouldFailAuth = true;
      pool.disconnectGateway('gw-1', true);
      const ok2 = await pool.wakeSlot('gw-1', 'manual-retry');
      assert.equal(ok2, 'reconnecting');
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(pool.getSlot('gw-1')?.authError, true);
      assert.equal(pool.getSlot('gw-1')?.connected, false);
    } finally {
      pool.disconnectAll();
    }
  });

  await t.test('宿主接线守卫：renderer/preload/ipc 关键接点不可遗漏', () => {
    assert.match(rendererSource, /buildSlotDefaultWsUrl\(/);
    assert.match(rendererSource, /desktopApi\?\.proxyWebSocketUrl/);
    assert.match(rendererSource, /function resetRuntimeOnDisconnect\(\): void \{\s*connectionEpoch\+\+;/);
    assert.match(preloadSource, /proxyWebSocketUrl\?\s*:\s*\(wsUrl:\s*string\)\s*=>\s*string/);
    assert.match(ipcSource, /extractCookieHeader\(loginRes\.headers\)/);
  });
});
