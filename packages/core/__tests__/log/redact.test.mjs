/**
 * 日志脱敏不变量。
 *
 * 【为什么需要】`model.save_key` 的 API Key 会经过 GatewayClient.call 的统一调试日志。
 * 若只断言"代码里调用了 redactSensitive"，把实现改成恒等函数也不会变红；
 * 这里直接对函数输出做断言，并覆盖嵌套、数组、缩写键与循环引用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { redactSensitive, redactInteractivePayload, isSensitiveKey } from '../../dist/log/redact.js';

test('api_key / password / token 等键必须被替换为固定掩码', () => {
  const input = {
    slug: 'openrouter',
    api_key: 'sk-or-secret-value',
    apiKey: 'camel-case',
    'x-api-key': 'header-case',
    password: 'hunter2',
    access_token: 'at-123',
    Authorization: 'Bearer xyz',
    client_secret: 'sekret',
    cookie: 'hermes_session=abc',
  };
  const out = redactSensitive(input);
  assert.equal(out.slug, 'openrouter');
  for (const key of ['api_key', 'apiKey', 'x-api-key', 'password', 'access_token', 'Authorization', 'client_secret', 'cookie']) {
    assert.equal(out[key], '[REDACTED]', `${key} 必须脱敏`);
  }
});

test('普通字段、数字与布尔值原样保留', () => {
  const out = redactSensitive({ profile: 'default', include_unconfigured: true, count: 3, ratio: 0.5, nil: null });
  assert.deepEqual(out, { profile: 'default', include_unconfigured: true, count: 3, ratio: 0.5, nil: null });
});

test('嵌套对象与数组递归脱敏，数组本身不被整体替换', () => {
  const out = redactSensitive({
    servers: [
      { name: 'github', bearer_token: 'ghp_xxx' },
      { name: 'slack', env: [{ key: 'SLACK_TOKEN', value: 'xoxb' }] },
    ],
    auth: { password: 'nested' },
  });
  assert.equal(out.servers.length, 2);
  assert.equal(out.servers[0].bearer_token, '[REDACTED]');
  assert.equal(out.servers[0].name, 'github');
  assert.equal(out.servers[1].env[0].value, 'xoxb', 'value 不是敏感键，不应被误杀');
  assert.equal(out.auth.password, '[REDACTED]');
});

test('不得修改入参（日志脱敏不能污染真实请求）', () => {
  const input = { api_key: 'sk-live', nested: { token: 't' } };
  const snapshot = JSON.stringify(input);
  redactSensitive(input);
  assert.equal(JSON.stringify(input), snapshot);
});

test('循环引用与超深结构不得抛错', () => {
  const cyclic = { name: 'root' };
  cyclic.self = cyclic;
  const out = redactSensitive(cyclic);
  assert.equal(out.self, '[Circular]');

  let deep = { value: 1 };
  for (let i = 0; i < 20; i += 1) deep = { child: deep };
  assert.doesNotThrow(() => redactSensitive(deep));
  assert.equal(JSON.stringify(redactSensitive(deep)).includes('[Truncated]'), true);
});

test('键名判定：snake_case 与 camelCase 都命中，key_env / token_count 不误杀', () => {
  assert.equal(isSensitiveKey('api_key'), true);
  assert.equal(isSensitiveKey('API-KEY'), true);
  assert.equal(isSensitiveKey('accessToken'), true);
  assert.equal(isSensitiveKey('refreshToken'), true);
  assert.equal(isSensitiveKey('clientSecret'), true);
  assert.equal(isSensitiveKey('key_env'), false);
  assert.equal(isSensitiveKey('token_count'), false);
  assert.equal(isSensitiveKey('model'), false);
});

test('camelCase 凭据字段必须脱敏（曾经只认 snake_case 而漏网）', () => {
  const out = redactSensitive({ accessToken: 'at', refreshToken: 'rt', apiKey: 'ak' });
  assert.deepEqual(out, { accessToken: '[REDACTED]', refreshToken: '[REDACTED]', apiKey: '[REDACTED]' });
});

test('method 级额外字段：mcp.servers.set_api_key 的 value 必须脱敏', () => {
  const params = { profile: 'default', name: 'github', value: 'sk-live-secret' };
  const withoutExtra = redactSensitive(params);
  assert.equal(withoutExtra.value, 'sk-live-secret', '通用规则不猜未知键名');
  const withExtra = redactSensitive(params, { extraKeys: ['value'] });
  assert.equal(withExtra.value, '[REDACTED]');
  assert.equal(withExtra.name, 'github');
});

test('redactInteractivePayload 覆盖所有交互方法、嵌套 env map 掩码与深度上限', () => {
  // 1. 原始/空/非对象载荷分支
  assert.equal(redactInteractivePayload('secret', null), null);
  assert.equal(redactInteractivePayload('secret', undefined), undefined);
  assert.equal(redactInteractivePayload('secret', 'raw-pw'), '[REDACTED]');
  assert.equal(redactInteractivePayload('secret', ''), '');
  assert.equal(redactInteractivePayload('session.list', 'plain'), 'plain');

  // 2. request.answer & preview.act & vault.save_login & default fallback
  const ans = redactInteractivePayload('request.answer', { id: 'r1', result: { value: 'v1' }, ok: true });
  assert.equal(ans.result, '[REDACTED]');
  assert.equal(ans.ok, true);

  const act = redactInteractivePayload('preview.act', { action: 'fill', vault: 'pw', selector: '#a' });
  assert.equal(act.vault, '[REDACTED]');
  assert.equal(act.selector, '#a');

  const vaultLogin = redactInteractivePayload('vault.save_login', {
    identifier: 'alice@example.com',
    value: 'pw',
    site: 'github.com',
  });
  assert.equal(vaultLogin.identifier, '[REDACTED]');
  assert.equal(vaultLogin.value, '[REDACTED]');
  assert.equal(vaultLogin.site, 'github.com');

  const normal = redactInteractivePayload('clarify.respond', { answer: 'opt-a', token: 't' });
  assert.equal(normal.answer, 'opt-a');
  assert.equal(normal.token, '[REDACTED]');

  // 3. connection.respond / mcp.servers.add 全形态 env map（object/array/scalar/null/超深层）
  let nested = { env: { SKIP: 'x' } };
  for (let i = 0; i < 8; i += 1) nested = { child: nested };
  const conn = redactInteractivePayload('connection.respond', {
    targets: [
      {
        name: 'linear',
        bearer_token: 'tok-1',
        env: { CUSTOM_ENV: 'secret-1', ANOTHER: 'secret-2' },
      },
      { env: [{ value: 'secret-3', label: 'A' }] },
      { env: 'raw-env-string' },
      { env: null },
    ],
    nested,
  });
  assert.equal(conn.targets[0].bearer_token, '[REDACTED]');
  assert.deepEqual(conn.targets[0].env, { CUSTOM_ENV: '[REDACTED]', ANOTHER: '[REDACTED]' });
  assert.deepEqual(conn.targets[1].env, [{ value: '[REDACTED]', label: 'A' }]);
  assert.equal(conn.targets[2].env, '[REDACTED]');
  assert.equal(conn.targets[3].env, null);

  const mcpAdd = redactInteractivePayload('mcp.servers.add', {
    name: 'my-mcp',
    env: { OPENAI_API_KEY: 'sk-123' },
    bearer_token: 'bt-1',
  });
  assert.deepEqual(mcpAdd.env, { OPENAI_API_KEY: '[REDACTED]' });
  assert.equal(mcpAdd.bearer_token, '[REDACTED]');

  // 发送前对大附件二进制载荷做长度摘要，避免 15~60MB base64 撑爆 debug 日志与 safeSerialize。
  for (const methodName of ['file.attach', 'image.attach_bytes', 'pdf.attach', 'groups.attachment.upload']) {
    const bigStr = 'A'.repeat(512);
    const raw = {
      session_id: 's1',
      name: 'big.bin',
      data_url: `data:application/octet-stream;base64,${bigStr}`,
      content_base64: bigStr,
      data: bigStr,
      data_base64: bigStr,
    };
    const out = redactInteractivePayload(methodName, raw);
    assert.match(out.data_url, /^\[BinaryPayload \d+ chars\]$/);
    assert.equal(out.content_base64, '[BinaryPayload 512 chars]');
    assert.equal(out.data, '[BinaryPayload 512 chars]');
    assert.equal(out.data_base64, '[BinaryPayload 512 chars]');
    assert.equal(out.name, 'big.bin');
    assert.equal(raw.content_base64, bigStr, '摘要脱敏绝不能篡改原始请求对象');
  }

  const shortPayload = redactInteractivePayload('file.attach', {
    session_id: 's1',
    name: 'small.txt',
    data_url: 'data:text/plain;base64,SGVsbG8=',
  });
  assert.equal(shortPayload.data_url, 'data:text/plain;base64,SGVsbG8=');

  // 非附件上传方法、非对象入参、非二进制键与长度边界 256 vs 257 验证
  const bigStr512 = 'A'.repeat(512);
  const nonBinaryOut = redactInteractivePayload('session.list', { data_url: bigStr512 });
  assert.equal(nonBinaryOut.data_url, bigStr512, '非附件方法不得触发二进制长度摘要');

  assert.equal(redactInteractivePayload('file.attach', null), null);
  assert.equal(redactInteractivePayload('file.attach', bigStr512), bigStr512);
  const arrPayload = [bigStr512];
  const arrOut = redactInteractivePayload('file.attach', arrPayload);
  assert.equal(Array.isArray(arrOut), true, '数组入参必须保持数组形态');
  assert.equal(arrOut[0], bigStr512);

  const nonKeyOut = redactInteractivePayload('file.attach', {
    filename: bigStr512,
    data_url: { length: 512 },
  });
  assert.equal(nonKeyOut.filename, bigStr512, '非二进制白名单键不得被摘要替换');
  assert.deepEqual(nonKeyOut.data_url, { length: 512 }, '非字符串值不得按 .length 触发摘要');

  const exact256 = 'B'.repeat(256);
  const exact257 = 'B'.repeat(257);
  const boundary256 = redactInteractivePayload('file.attach', { data_url: exact256 });
  const boundary257 = redactInteractivePayload('file.attach', { data_url: exact257 });
  assert.equal(boundary256.data_url, exact256, '恰好 256 字符不得摘要');
  assert.equal(boundary257.data_url, '[BinaryPayload 257 chars]', '超过 256 字符必须摘要');
});
